import type { DenWorldId } from "@codeden/contracts";
import { useState } from "react";
import { isChunkLoadError } from "@/lib/chunk-error";
import { TooSlowError } from "./model/pace";
import { NoWebglError } from "./world-stage";
import { askForWebgl, FALLBACK_WORLD, hasWebgl, WORLDS } from "./worlds/registry";

type Shown = DenWorldId | "plain";

/**
 * Why a world can't be shown. `never`: this browser draws no WebGL. `gone`: it did, and has
 * switched it off for this page, which browsers do for a few minutes when the graphics stop twice
 * in a row. `lost`: its graphics stopped, and could start again. `slow`: this computer can't keep
 * up with it. `broken`: anything else.
 */
type Trouble = "never" | "gone" | "lost" | "slow" | "broken";

/** Another world than the chosen one is shown. */
export interface Instead {
  /** What happened, for the conversation and the cog's panel. */
  why: string;
  /** What the way back is called; null when this browser can't show the chosen world at all. */
  back: string | null;
  /** Shows the chosen world again; false when that can't be yet. */
  goBack: () => boolean;
}

const entryOf = (world: Shown) => WORLDS.find((w) => w.id === world);
const nameOf = (world: Shown) => entryOf(world)?.name ?? "the plain view";

function whyOf(trouble: Trouble, wanted: string, shown: string): string {
  switch (trouble) {
    case "never":
      return `${wanted} needs WebGL, which this browser doesn't have right now, so this is ${shown}.`;
    case "gone":
      return `The browser has switched off the graphics that ${wanted} needs, usually for a few minutes, so this is ${shown}.`;
    case "lost":
      return `The graphics of ${wanted} stopped, so this is ${shown}.`;
    case "slow":
      return `This computer draws ${wanted} too slowly to work in, so this is ${shown}.`;
    case "broken":
      return `${wanted} ran into a problem, so this is ${shown}.`;
  }
}

function troubleFrom(failed: Shown, reason: unknown): Trouble {
  if (reason instanceof TooSlowError) return "slow";
  if (entryOf(failed)?.webgl && !askForWebgl()) return "gone";
  return reason instanceof NoWebglError ? "lost" : "broken";
}

/** Which world is on screen: the chosen one, or the one that stands in while that can't run here. */
export function useWorld(
  saved: DenWorldId | undefined,
  save: (world: DenWorldId, name: string) => void,
) {
  /** Chosen here, shown at once while the server saves it. */
  const [picked, setPicked] = useState<DenWorldId | null>(null);
  /** Worlds that couldn't run in this browser, this visit. */
  const [troubles, setTroubles] = useState<ReadonlyMap<Shown, Trouble>>(new Map());
  /** Their code is gone since CodeDen was updated. */
  const [outdated, setOutdated] = useState(false);

  const troubleOf = (world: Shown): Trouble | null => {
    const own = troubles.get(world);
    if (own || !entryOf(world)?.webgl || hasWebgl()) return own ?? null;
    return [...troubles.values()].includes("gone") ? "gone" : "never";
  };
  const chosen = picked ?? saved;
  const wanted = chosen ?? "lights";
  // Which one it is isn't known yet: nothing has to be drawn, so nothing is asked of the browser.
  const trouble = chosen ? troubleOf(wanted) : null;
  const shown: Shown = !trouble ? wanted : troubleOf(FALLBACK_WORLD) ? "plain" : FALLBACK_WORLD;

  /** Asking for a world again is asking to try it again, once the browser would let it. */
  const tryAgain = (world: DenWorldId): boolean => {
    if (entryOf(world)?.webgl && !askForWebgl()) return false;
    setTroubles((was) => new Map([...was].filter(([id, t]) => id !== world && t !== "gone")));
    return true;
  };

  return {
    world: shown,
    outdated,
    instead: trouble && {
      why: whyOf(trouble, nameOf(wanted), nameOf(shown)),
      back: trouble === "never" ? null : `Try ${nameOf(wanted)} again`,
      goBack: () => tryAgain(wanted),
    },
    choose(next: DenWorldId) {
      setPicked(next);
      if (troubleOf(next)) tryAgain(next);
      save(next, nameOf(next));
    },
    onFailed(failed: Shown, reason: unknown) {
      if (failed === "plain" || isChunkLoadError(reason)) {
        setOutdated(true);
        return;
      }
      const trouble = troubleFrom(failed, reason);
      if (trouble === "broken") console.error(`The Den's ${failed} world stopped`, reason);
      setTroubles((was) => new Map(was).set(failed, trouble));
    },
  };
}
