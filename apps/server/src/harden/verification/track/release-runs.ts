import { isActive, stateOf } from "./checks";
import type { TrackWorkflowRun } from "./ports";
import { isReleaseWorkflow } from "./release-workflow";

/** Which workflow run is a release's (`docs/codeharden-verification-page.md`, "Releases"). */

const isDry = (run: TrackWorkflowRun) => /\bdry[ -]run\b/i.test(run.title);
const names = (run: TrackWorkflowRun, tag: string) => run.title.split(/[\s(),]+/).includes(tag);

/** Whether a workflow run publishes this tag (its title names it, or it ran on it); no dry run. */
export function publishes(run: TrackWorkflowRun, tag: string): boolean {
  return !isDry(run) && (names(run, tag) || run.headBranch === tag);
}

/**
 * The newest dry run for a tag. Only one started where a real run is, on the default branch: a
 * branch that tries out another version of the workflow rehearses that, not this release.
 */
export function rehearsalOf(
  runs: readonly TrackWorkflowRun[],
  tag: string,
  defaultBranch: string,
): TrackWorkflowRun | null {
  const own = runs.filter((r) => isDry(r) && names(r, tag) && r.headBranch === defaultBranch);
  return own.sort((a, b) => b.id - a.id)[0] ?? null;
}

/**
 * The runs of the way a release was made. "Release CodeHarden" does all of it, so its run counts
 * alone, unless it stopped and "Desktop installers" made the release instead: then none of its
 * jobs is asked for.
 */
export function runsThatCount<T extends { run: TrackWorkflowRun }>(runs: readonly T[]): T[] {
  const whole = runs.filter((r) => isReleaseWorkflow(r.run));
  const other = runs.filter((r) => !isReleaseWorkflow(r.run));
  const goesOrPassed = (r: T) => isActive(stateOf(r.run)) || stateOf(r.run) === "passed";
  if (whole.some(goesOrPassed)) return whole;
  return whole.length === 0 || other.some(goesOrPassed) ? other : whole;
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
