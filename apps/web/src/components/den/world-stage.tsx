import type { DenWorldId } from "@codeden/contracts";
import { useEffect, useEffectEvent, useRef, useState } from "react";
import { WaitingForServer } from "@/components/common/lazy-component";
import { LinkConfirmDialog } from "@/components/thread/link-confirm-dialog";
import { isChunkLoadError } from "@/lib/chunk-error";
import { platform } from "@/lib/platform";
import { isServerThere, untilServerThere } from "@/lib/server-there";
import { type Awake, createAwake } from "./awake";
import type { DenEngine, World, WorldHost, WorldSetting } from "./model/engine";
import { isOwnRepository, linkTarget } from "./model/links";
import { hasWebgl, loadWorld, WORLDS } from "./worlds/registry";

export interface WorldStageProps {
  engine: DenEngine;
  world: DenWorldId | "plain";
  theme: "light" | "dark";
  reduced: boolean;
  /** The element with the settings cog, which every world places where it belongs. */
  controls: HTMLElement;
  /** Keeps the controls showing while the cog's panel is open. */
  panelOpen: boolean;
  /** Keeps them showing for another reason, such as the introduction explaining them. */
  keepControls?: boolean;
  /** The switches the world on screen adds to the panel; empty again when it goes. */
  onSettings: (settings: WorldSetting[]) => void;
  openFullApp: () => void;
  /** Leaves for a page of the full app that a reply links to; its home without this. */
  openPage?: (path: string) => void;
  /** The world can't run here: it didn't load, threw while it was set up, or gave up. */
  onFailed: (world: DenWorldId | "plain", reason: unknown) => void;
  onMounted?: (world: World, host: WorldHost) => void;
}

/** A lost WebGL context that hasn't come back by then won't. */
const CONTEXT_GRACE_MS = 3_000;

/** Why a world can't draw with WebGL here, so the page can say so. */
export class NoWebglError extends Error {}

/** The screen a world draws on: loads the chosen one, mounts it, and takes it down again. */
export function WorldStage({
  engine,
  world,
  theme,
  reduced,
  controls,
  panelOpen,
  keepControls = false,
  onSettings,
  openFullApp,
  openPage = openFullApp,
  onFailed,
  onMounted,
}: WorldStageProps) {
  const frame = useRef<HTMLDivElement>(null);
  const draft = useRef("");
  const now = useRef({ theme, reduced });
  /** The panel keeps the keyboard while a world is being chosen in it. */
  const mayFocus = useEffectEvent(() => !panelOpen);
  const listeners = useRef({ theme: new Set<() => void>(), motion: new Set<() => void>() });

  useEffect(() => {
    now.current.theme = theme;
    const root = frame.current?.firstElementChild;
    if (root instanceof HTMLElement) root.dataset.theme = theme;
    for (const listen of listeners.current.theme) listen();
  }, [theme]);
  useEffect(() => {
    now.current.reduced = reduced;
    const root = frame.current?.firstElementChild;
    if (root instanceof HTMLElement) root.dataset.motion = reduced ? "reduced" : "full";
    for (const listen of listeners.current.motion) listen();
  }, [reduced]);

  const failed = useEffectEvent((reason: unknown) => onFailed(world, reason));
  const mounted = useEffectEvent((made: World, host: WorldHost) => onMounted?.(made, host));
  const leave = useEffectEvent(() => openFullApp());
  const leaveFor = useEffectEvent((path: string) => openPage(path));
  /** An address in a reply that is shown in full before it opens. */
  const [asking, setAsking] = useState<string | null>(null);
  /** The world's code can't load while the server is gone. */
  const [waiting, setWaiting] = useState(false);
  const tellSettings = useEffectEvent((settings: WorldSetting[]) => onSettings(settings));

  const awake = useRef<Awake | null>(null);
  useEffect(() => {
    if (!frame.current) return;
    const made = createAwake({ area: frame.current, controls, engine });
    awake.current = made;
    return () => {
      awake.current = null;
      made.destroy();
    };
  }, [controls, engine]);
  useEffect(() => awake.current?.hold("panel", panelOpen), [panelOpen]);
  useEffect(() => awake.current?.hold("kept", keepControls), [keepControls]);

  useEffect(() => {
    const place = frame.current;
    if (!place) return;
    let made: World | null = null;
    let over = false;
    const leaving = new AbortController();
    let lost: ReturnType<typeof setTimeout> | undefined;
    const { theme: onTheme, motion: onMotion } = listeners.current;
    const listenTo = (set: Set<() => void>) => (listen: () => void) => {
      set.add(listen);
      return () => set.delete(listen);
    };

    // Each world gets a fresh element, so nothing one leaves behind reaches the next.
    const root = document.createElement("div");
    root.className = "absolute inset-0 overflow-hidden";
    root.dataset.world = world;
    root.dataset.theme = now.current.theme;
    root.dataset.motion = now.current.reduced ? "reduced" : "full";
    root.dataset.factory = engine.state.factory;
    const showAwake = () => {
      root.dataset.awake = String(awake.current?.value ?? false);
    };
    showAwake();
    const offAwake = awake.current?.on(showAwake);
    const settings: WorldSetting[] = [];
    place.replaceChildren(root);
    const offFactory = engine.on("factory", (e) => {
      root.dataset.factory = e.factory;
    });
    const offReset = engine.on("reset", () => {
      root.dataset.factory = engine.state.factory;
    });

    const giveUp = (reason: unknown) => {
      if (!over) failed(reason);
    };
    const onLost = () => {
      clearTimeout(lost);
      lost = setTimeout(
        () => giveUp(new NoWebglError("The drawing context was lost")),
        CONTEXT_GRACE_MS,
      );
    };
    const onRestored = () => clearTimeout(lost);
    // These events don't bubble; capturing still sees them.
    root.addEventListener("webglcontextlost", onLost, true);
    root.addEventListener("webglcontextrestored", onRestored, true);

    const host: WorldHost = {
      root,
      engine,
      get theme() {
        return now.current.theme;
      },
      get reduced() {
        return now.current.reduced;
      },
      onTheme: listenTo(onTheme),
      onMotion: listenTo(onMotion),
      openLink(href) {
        const target = linkTarget(href);
        if (target?.kind === "app") leaveFor(target.path);
        else if (target && isOwnRepository(target.url, engine.state.works))
          platform.openExternal(target.url);
        else if (target) setAsking(target.url);
      },
      openFullApp: () => leave(),
      controls,
      get awake() {
        return awake.current?.value ?? false;
      },
      onAwake: (listen) => awake.current?.on(listen) ?? (() => {}),
      addSetting(setting) {
        settings.push(setting);
        if (!over) tellSettings([...settings]);
      },
      giveUp,
    };
    const load = async () => {
      try {
        return await loadWorld(world);
      } catch (reason) {
        if (!isChunkLoadError(reason) || (await isServerThere())) throw reason;
        leaving.signal.throwIfAborted();
        setWaiting(true);
        await untilServerThere(leaving.signal);
        setWaiting(false);
        return await loadWorld(world);
      }
    };
    const open = async () => {
      if (WORLDS.find((w) => w.id === world)?.webgl && !hasWebgl())
        throw new NoWebglError("This browser can't draw WebGL 2");
      const mount = await load();
      if (over) return;
      made = mount(host);
      setDraft(root, draft.current);
      if (mayFocus()) made.focus();
      mounted(made, host);
    };
    open().catch(giveUp);

    return () => {
      over = true;
      leaving.abort();
      setWaiting(false);
      clearTimeout(lost);
      root.removeEventListener("webglcontextlost", onLost, true);
      offFactory();
      offReset();
      draft.current = fieldOf(root)?.value ?? draft.current;
      offAwake?.();
      tellSettings([]);
      controls.remove();
      try {
        made?.destroy();
      } finally {
        onTheme.clear();
        onMotion.clear();
        root.remove();
      }
    };
  }, [engine, world, controls]);

  return (
    <>
      <div ref={frame} className="relative h-full w-full" />
      {waiting && (
        <div className="absolute inset-0">
          <WaitingForServer />
        </div>
      )}
      {asking && (
        <LinkConfirmDialog
          isOpen
          url={asking}
          onClose={() => setAsking(null)}
          onConfirm={() => platform.openExternal(asking)}
        />
      )}
    </>
  );
}

/** The world's message field: its one text field. */
function fieldOf(root: HTMLElement): HTMLTextAreaElement | HTMLInputElement | null {
  return root.querySelector("textarea, input[type='text'], input:not([type])");
}

function setDraft(root: HTMLElement, text: string): void {
  const field = fieldOf(root);
  if (!field || !text) return;
  field.value = text;
  field.dispatchEvent(new Event("input", { bubbles: true }));
}
