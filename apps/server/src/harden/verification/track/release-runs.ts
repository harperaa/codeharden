import { isActive, stateOf } from "./checks";
import type { TrackWorkflowRun } from "./ports";

/** Which workflow run is a release's (`docs/codeharden-verification-page.md`, "Releases"). */

/** Whether a workflow run publishes this tag (its title names it, or it ran on it); no dry run. */
export function publishes(run: TrackWorkflowRun, tag: string): boolean {
  if (/\bdry[ -]run\b/i.test(run.title)) return false;
  const named = run.title.split(/[\s(),]+/).includes(tag);
  return named || run.headBranch === tag;
}

/**
 * The run of one workflow that counts for a tag: the newest under way, else the newest that
 * succeeded (a later one that was cancelled changed nothing that is out), else the newest.
 */
export function countingRun(
  runs: readonly TrackWorkflowRun[],
  tag: string,
): TrackWorkflowRun | null {
  const own = runs.filter((r) => publishes(r, tag)).sort((a, b) => b.id - a.id);
  return (
    own.find((r) => isActive(stateOf(r))) ??
    own.find((r) => stateOf(r) === "passed") ??
    own[0] ??
    null
  );
}
