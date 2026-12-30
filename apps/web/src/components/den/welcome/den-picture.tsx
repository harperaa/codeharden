import type { DenWorldId } from "@codeden/contracts";
import { useEffect, useRef, useState } from "react";
import { usePrefersReducedMotion } from "@/lib/motion";
import { cn } from "@/lib/utils";
import { useResolvedTheme } from "@/stores/theme";
import type { DenEngine, World, WorldHost } from "../model/engine";
import { FALLBACK_WORLD, hasWebgl, loadWorld } from "../worlds/registry";
import { type PictureSize, Scaled } from "./scaled";

/** The world the Den opens with, which is what a first picture of it has to show. */
const PICTURED: DenWorldId = "lights";

/**
 * The Den as a living picture: a real world on `engine`, small, and only to look at. Without
 * WebGL it is the world that needs none.
 */
export function DenPicture({
  engine,
  size,
  className,
}: {
  engine: DenEngine;
  size: PictureSize;
  className?: string;
}) {
  const [world, setWorld] = useState<DenWorldId>(() => (hasWebgl() ? PICTURED : FALLBACK_WORLD));
  const [shown, setShown] = useState(false);
  const place = useRef<HTMLDivElement>(null);
  const theme = useResolvedTheme();
  const reduced = usePrefersReducedMotion();
  const now = useRef({ theme, reduced });
  const listeners = useRef({ theme: new Set<() => void>(), motion: new Set<() => void>() });

  useEffect(() => {
    const root = place.current?.firstElementChild;
    now.current = { theme, reduced };
    if (root instanceof HTMLElement) {
      root.dataset.theme = theme;
      root.dataset.motion = reduced ? "reduced" : "full";
    }
    for (const listen of listeners.current.theme) listen();
    for (const listen of listeners.current.motion) listen();
  }, [theme, reduced]);

  useEffect(() => {
    const parent = place.current;
    if (!parent) return;
    let made: World | null = null;
    let over = false;
    const root = document.createElement("div");
    root.className = "absolute inset-0 overflow-hidden";
    Object.assign(root.dataset, {
      world,
      theme: now.current.theme,
      motion: now.current.reduced ? "reduced" : "full",
      factory: engine.state.factory,
      awake: "false",
    });
    parent.replaceChildren(root);
    const giveUp = () => {
      if (!over) setWorld(FALLBACK_WORLD);
    };
    const listenTo = (set: Set<() => void>) => (listen: () => void) => {
      set.add(listen);
      return () => set.delete(listen);
    };
    const host: WorldHost = {
      root,
      engine,
      picture: true,
      get theme() {
        return now.current.theme;
      },
      get reduced() {
        return now.current.reduced;
      },
      onTheme: listenTo(listeners.current.theme),
      onMotion: listenTo(listeners.current.motion),
      openLink: () => {},
      openFullApp: () => {},
      controls: document.createElement("div"),
      awake: false,
      onAwake: () => () => {},
      addSetting: () => {},
      giveUp,
    };
    loadWorld(world)
      .then((mount) => {
        if (over) return;
        made = mount(host);
        setShown(true);
      })
      .catch(giveUp);
    return () => {
      over = true;
      try {
        made?.destroy();
      } finally {
        root.remove();
      }
    };
  }, [engine, world]);

  return (
    <Scaled
      size={size}
      className={cn(
        "bg-[#07080b] transition-opacity duration-700",
        !shown && "opacity-0",
        className,
      )}
    >
      <div ref={place} className="relative size-full" />
    </Scaled>
  );
}
