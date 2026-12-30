import type { DenWorldId } from "@codeden/contracts";
import { useEffect, useEffectEvent, useRef, useState } from "react";
import { useViewport } from "@/lib/viewport";
import { skipFirstVisit } from "../awake";
import { createDemoEngine } from "../demo/engine";
import { DenControls } from "../den-controls";
import type { DenState, WorldHost, WorldSetting } from "../model/engine";
import { type Pointed, usePointing } from "../pointing";
import type { Instead } from "../use-world";
import { WorkList } from "../work-list";
import { WorldStage, type WorldStageProps } from "../world-stage";
import { Guide } from "./guide";
import { type LessonEnd, type LessonPage, teach } from "./lesson";

export interface IntroductionProps
  extends Pick<WorldStageProps, "world" | "theme" | "reduced" | "openFullApp" | "onFailed"> {
  /** How far the person's own factories go by themselves, so the example looks like theirs. */
  factory: DenState["factory"];
  /** Their factories by name; undefined while that isn't known yet. */
  factories: string[] | undefined;
  onWorld: (world: DenWorldId) => void;
  /** Why another world than the chosen one is shown. */
  instead: Instead | null;
  onEnd: (end: LessonEnd) => void;
}

/**
 * The Den, the first time (§13): the chosen world on the scripted engine, and the orchestrator
 * teaching by asking for things (`lesson.ts`). Nothing in it reaches the server but the choice of
 * a world. Escape, or the one button in the corner, ends it at any point.
 */
export function Introduction({ world, factory, ...props }: IntroductionProps) {
  const { theme, reduced, openFullApp, onFailed } = props;
  const [guide, setGuide] = useState<Guide | null>(null);
  const [controls] = useState(() => document.createElement("div"));
  const [panelOpen, setPanelOpen] = useState(false);
  const [keepControls, setKeepControls] = useState(false);
  const [pointed, setPointed] = useState<Pointed | null>(null);
  usePointing(pointed);
  const [worldSettings, setWorldSettings] = useState<WorldSetting[]>([]);
  const host = useRef<WorldHost | null>(null);
  const [onWorldListeners] = useState(() => new Set<() => void>());
  const { coarse: touch } = useViewport();
  const [opening] = useState(factory);

  const why = props.instead?.why ?? null;
  const now = useEffectEvent(() => ({
    touch,
    factories: props.factories,
    // Without WebGL there is no other world to change to.
    canChangeWorld: props.instead === null || props.instead.back !== null,
    sound: worldSettings.find((s) => s.id === "sound" && !s.get()),
  }));
  const end = useEffectEvent((how: LessonEnd) => props.onEnd(how));

  useEffect(() => {
    skipFirstVisit();
    const over = new AbortController();
    const demo = createDemoEngine({ scene: "busy", factory: opening, hello: null, calm: true });
    demo.takeOver();
    setGuide(new Guide(demo, over.signal, setPointed));
    return () => {
      over.abort(new DOMException("The introduction is over", "AbortError"));
      demo.destroy();
      setGuide(null);
      setPointed(null);
    };
  }, [opening]);

  // Before the lesson says its first words, when that is known by then.
  useEffect(() => {
    if (guide && why) guide.demo.say(why);
  }, [guide, why]);

  useEffect(() => {
    if (!guide) return;
    const page: LessonPage = {
      get touch() {
        return now().touch;
      },
      factories: () => now().factories,
      get canChangeWorld() {
        return now().canChangeWorld;
      },
      get awake() {
        return host.current?.awake ?? false;
      },
      get soundOn() {
        const { sound } = now();
        return sound ? () => sound.set(true) : null;
      },
      onAwake: (listen) => host.current?.onAwake(listen) ?? (() => {}),
      keepControls: setKeepControls,
      // Once the world has put the keyboard back: focus moving elsewhere would close it again.
      settings: (open) => void setTimeout(() => setPanelOpen(open), 0),
      onWorld: (listen) => {
        onWorldListeners.add(listen);
        return () => onWorldListeners.delete(listen);
      },
    };
    teach(guide, page)
      .then((how) => end(how))
      .catch((error: unknown) => {
        if (!(error instanceof DOMException && error.name === "AbortError")) throw error;
      });
  }, [guide, onWorldListeners]);

  // One key at any point; while the cog's panel is open, that key is the panel's.
  const skip = useEffectEvent((event: KeyboardEvent) => {
    if (event.key !== "Escape" || event.defaultPrevented || panelOpen) return;
    event.preventDefault();
    props.onEnd("den");
  });
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => skip(event);
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  const choose = (next: DenWorldId) => {
    props.onWorld(next);
    if (next !== world) for (const listen of [...onWorldListeners]) listen();
  };

  if (!guide) return null;
  return (
    <>
      <button
        type="button"
        onClick={() => props.onEnd("den")}
        className="absolute top-[max(0.75rem,env(safe-area-inset-top))] right-3 z-10 flex min-h-10 items-center gap-2 rounded-full px-3 text-[13px] text-foreground/85 outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring max-sm:top-[env(safe-area-inset-top)] max-sm:right-1 max-sm:items-start max-sm:pt-2"
        data-testid="den-introduction-skip"
      >
        Skip the example
        {!touch && <kbd className="font-sans text-2xs text-foreground/75">Esc</kbd>}
      </button>
      <WorldStage
        engine={guide.engine}
        world={world}
        theme={theme}
        reduced={reduced}
        controls={controls}
        panelOpen={panelOpen}
        keepControls={keepControls}
        onSettings={setWorldSettings}
        openFullApp={openFullApp}
        onFailed={onFailed}
        onMounted={(_, made) => {
          host.current = made;
        }}
      />
      <WorkList engine={guide.engine} />
      <DenControls
        into={controls}
        open={panelOpen}
        onOpenChange={setPanelOpen}
        world={world}
        onWorld={choose}
        instead={props.instead}
        worldSettings={worldSettings}
        openFullApp={openFullApp}
        example
      />
    </>
  );
}
