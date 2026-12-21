import { VERIFICATION_FLAKY_ITEMS_MAX } from "@codeden/contracts";
import { type CiResult, type HeadChecks, VERIFICATION_STATUS_CONTEXT } from "./ci";

/**
 * One automatic re-run of CI's failed jobs per head (`docs/codeharden-verification-design.md`
 * §3.2, "CI"; §10 decision 3). When CI fails on a head, the failed GitHub Actions jobs are re-run
 * once through GitHub's "re-run failed jobs"; a pass on that re-run is recorded as `ci` passed
 * with `flaky: true` and the job names, never as a plain pass. A second failure is a failure.
 * Verification never edits CI's workflow. Pure: the driver asks GitHub and records.
 *
 * "Once per head" is read from GitHub, so it holds across a restart: a workflow run on the head
 * whose attempt is above 1 was re-run already (by this rule or by a person), and no workflow run
 * on that head is re-run again.
 */

/** A GitHub Actions workflow run on the head, as `GET /actions/runs?head_sha=` lists it. */
export interface HeadWorkflowRun {
  id: number;
  name: string;
  /** `run_attempt`: 1 for the first run, 2 after one re-run. */
  attempt: number;
  /** `queued`, `in_progress`, `completed`, … */
  status: string;
  conclusion: string | null;
}

/** What this run asked of GitHub, kept in memory until GitHub shows the re-run. */
export interface CiRerunAsked {
  /** CI's failed check names when the re-run was asked: the flaky items if it then passes. */
  names: string[];
  atMs: number;
  /** GitHub refused the request (its error): the failure stands, and it isn't asked again. */
  refused?: string;
}

/** How long a re-run GitHub accepted may take to show on the head before the failure stands. */
export const CI_RERUN_SHOW_MS = 10 * 60_000;

/** Conclusions GitHub's "re-run failed jobs" re-runs. */
const RERUNNABLE = new Set(["failure", "timed_out"]);

export type CiRerunDecision =
  /** Nothing to do: CI's result stands as it is. */
  | { kind: "none" }
  /** Ask GitHub to re-run these workflow runs' failed jobs now; CI reads as pending. */
  | { kind: "rerun"; runIds: number[]; names: string[] }
  /** A re-run is under way (or asked and not yet shown): CI reads as pending. */
  | { kind: "waiting" };

/** The re-run's pending reason, for the `ci` check's detail. */
export const CI_RERUN_PENDING = "Re-running CI's failed jobs once on this head";

/**
 * Whether every failing CI report on the head is a GitHub Actions check run: a commit status or
 * another app's check can't be re-run, and the run would fail on it anyway.
 */
function onlyActionsFailed(head: HeadChecks): boolean {
  const failed = new Set(["success", "neutral", "skipped"]);
  const statusFailed = head.statuses.some(
    (s) =>
      s.context !== VERIFICATION_STATUS_CONTEXT && (s.state === "failure" || s.state === "error"),
  );
  const otherApp = head.runs.some(
    (r) =>
      r.status === "completed" && !failed.has(r.conclusion ?? "") && r.app !== "github-actions",
  );
  return !statusFailed && !otherApp;
}

/**
 * The rule. `ci` is CI's result on the head as `computeCi` gave it; `asked` is this run's own
 * request, if it made one.
 */
export function decideCiRerun(i: {
  ci: CiResult;
  head: HeadChecks;
  workflowRuns: readonly HeadWorkflowRun[];
  asked: CiRerunAsked | null;
  nowMs: number;
}): CiRerunDecision {
  // Only a plain failure: one that needs a person (a listed check never reported) isn't CI's
  // jobs failing, and a re-run wouldn't change that.
  if (i.ci.state !== "failure" || i.ci.person) return { kind: "none" };
  const rerunning = i.workflowRuns.some((w) => w.attempt > 1 && w.status !== "completed");
  if (rerunning) return { kind: "waiting" };
  // Already re-run on this head (attempt above 1, finished): the failure stands.
  if (i.workflowRuns.some((w) => w.attempt > 1)) return { kind: "none" };
  if (i.asked?.refused) return { kind: "none" };
  if (i.asked) {
    // Asked, and GitHub doesn't show it yet: wait a while, then let the failure stand.
    return i.nowMs - i.asked.atMs < CI_RERUN_SHOW_MS ? { kind: "waiting" } : { kind: "none" };
  }
  if (!onlyActionsFailed(i.head)) return { kind: "none" };
  const failed = i.workflowRuns.filter(
    (w) => w.status === "completed" && RERUNNABLE.has(w.conclusion ?? ""),
  );
  if (failed.length === 0) return { kind: "none" };
  return {
    kind: "rerun",
    runIds: failed.map((w) => w.id),
    names: i.ci.failed.slice(0, VERIFICATION_FLAKY_ITEMS_MAX),
  };
}

/**
 * The flaky items when CI passed on the head: what this run saw fail before its re-run, else
 * (after a restart) the workflows that passed on a re-run. Empty when nothing was re-run: a
 * plain pass.
 */
export function ciFlakyItems(
  workflowRuns: readonly HeadWorkflowRun[],
  asked: CiRerunAsked | null,
): string[] {
  const rerunPassed = workflowRuns.filter(
    (w) => w.attempt > 1 && w.status === "completed" && w.conclusion === "success",
  );
  if (rerunPassed.length === 0) return [];
  const names = asked && asked.names.length > 0 ? asked.names : rerunPassed.map((w) => w.name);
  return [...new Set(names)].slice(0, VERIFICATION_FLAKY_ITEMS_MAX);
}

/** The status text's note for a flaky pass ("1 flaky CI job recorded"); null for a plain one. */
export function flakyNote(items: readonly string[]): string | null {
  if (items.length === 0) return null;
  return `${items.length} flaky CI job${items.length === 1 ? "" : "s"} recorded`;
}
