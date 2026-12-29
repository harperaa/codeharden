import type { HardenSettings } from "@codeden/contracts";
import { conflict } from "../services/errors";

/**
 * Upstream's factory tutorial (upstream 0.14 on; `docs/harden/UPSTREAM-DEVIATIONS.md`) builds a
 * small app and runs it through the factory's app preview, which CodeHarden keeps off until a
 * person turns it on (`factory-preview.ts`). Upstream reads the preview's refusal as "busy, try
 * again soon", so the tutorial would make a repository, switch a factory on and then wait forever.
 * Here it stops with a message instead, before any of that:
 * - `hardenTutorialPreviews` is what the tutorial sees of the preview: while previews are off, one
 *   that isn't running has failed, with the reason, which nothing tries again by itself;
 * - `hardenTutorialHeld` holds the tutorial in every step that still needs the app: nothing is
 *   made, asked for or switched on until previews are on and the person tries again.
 *
 * Who may use the tutorial's routes is in `this-computer.ts`. All of it works by shape, so this
 * module builds before upstream has the tutorial.
 */

/** What the tutorial says while previews are off. */
export const HARDEN_TUTORIAL_PREVIEW_OFF =
  "The tutorial runs its app on this computer, and app previews are off in CodeHarden. Turn them on in Settings › General › Factory app preview, then try again.";

/** The steps that come before the app has shown the person's change: without it they lead nowhere. */
const NEEDS_APP: ReadonlySet<string> = new Set([
  "ready",
  "vision",
  "repository",
  "switch_on",
  "ask",
  "change",
]);

/** Phases in which nothing of the app runs or is on its way. */
const AT_REST: ReadonlySet<string> = new Set(["idle", "ready", "failed"]);

/** Upstream's `FactoryPreviews`, as far as the tutorial uses it. */
interface PreviewsShape {
  status(projectId: string): { phase: string; error: string | null };
  act(projectId: string, request: never): Promise<unknown>;
}

/** Upstream's `Tutorial`, as far as the guard needs it. */
interface TutorialShape {
  status: string;
  step: string;
  busy: boolean;
  problem: { kind: string; detail: string | null; fix: unknown } | null;
}

/** The previews as the tutorial sees them, with whether they are off. */
export type HardenTutorialPreviews<T extends PreviewsShape> = Pick<T, "status" | "act"> & {
  hardenOff: () => boolean;
};

/** What the tutorial gets instead of `previews`; everyone else keeps those. */
export function hardenTutorialPreviews<T extends PreviewsShape>(
  previews: T,
  settings: () => Pick<HardenSettings, "factoryAppPreview">,
): HardenTutorialPreviews<T> {
  const hardenOff = () => !settings().factoryAppPreview;
  const status = (projectId: string) => {
    const now = previews.status(projectId);
    if (!hardenOff() || !AT_REST.has(now.phase)) return now;
    return { ...now, phase: "failed", error: HARDEN_TUTORIAL_PREVIEW_OFF };
  };
  const act: PreviewsShape["act"] = (projectId, request) => previews.act(projectId, request);
  return { hardenOff, status, act } as HardenTutorialPreviews<T>;
}

const areOff = (previews: object): boolean =>
  "hardenOff" in previews && typeof previews.hardenOff === "function" && previews.hardenOff();

/**
 * The tutorial as it stands while previews are off, saying so; null when it may go on. `answer` is
 * what the person answers now: starting the app is refused in the later steps too, with the same
 * words, rather than taken and not done.
 */
export function hardenTutorialHeld<T extends TutorialShape>(
  t: T,
  previews: object,
  answer?: string,
): T | null {
  if (t.status !== "active" || !areOff(previews)) return null;
  if (!NEEDS_APP.has(t.step)) {
    if (answer === "start_app") throw conflict(HARDEN_TUTORIAL_PREVIEW_OFF, "preview_off");
    return null;
  }
  // `setup` waits for the person's next try; every other kind may go on by itself.
  const problem = { kind: "setup", detail: HARDEN_TUTORIAL_PREVIEW_OFF, fix: null };
  return { ...t, busy: false, problem };
}
