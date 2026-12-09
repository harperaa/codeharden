import type { ChecksState, VerificationCause } from "@codeden/contracts";

/**
 * CI on a head as verification counts it (`docs/codeharden-verification-design.md` §3.2, "CI").
 * Not the factory's combined state, which counts every status (its own included) and takes a
 * skipped or neutral run as a success. Pure.
 */

/** The commit status verification posts on a head. */
export const VERIFICATION_STATUS_CONTEXT = "CodeHarden verification";

/** A check run on the head, as GitHub lists it. */
export interface HeadCheckRun {
  name: string;
  /** `queued`, `in_progress`, `completed`. */
  status: string;
  conclusion: string | null;
  /** The app that reported it (`github-actions`); null when unknown. */
  app: string | null;
}

/** A commit status on the head. */
export interface HeadStatus {
  context: string;
  /** `success`, `pending`, `failure`, `error`. */
  state: string;
}

export interface HeadChecks {
  runs: HeadCheckRun[];
  statuses: HeadStatus[];
}

export interface CiInput extends HeadChecks {
  /** The confirmed CI check names (`VerificationProjectSettings.ciChecks`); null or empty: none. */
  listed: readonly string[] | null;
  /**
   * Where the names came from. Names filled from merged pull requests' GitHub Actions runs count
   * only GitHub Actions runs, so another publisher using the same name can't stand in for the
   * check that was expected; names a person listed count any run or status of that name.
   */
  listedSource?: "merged_prs" | "person" | null;
  /** When the run first saw this head (ms). */
  firstSeenMs: number;
  nowMs: number;
  /** The factory's CI start grace. */
  graceMs: number;
  /** `ciPendingMinutes`. */
  pendingMinutes: number;
}

export interface CiResult {
  /** What `evaluateChecks` reads as `pr.checks`. */
  state: ChecksState;
  failed: string[];
  /** The `ci` check needs a person, with this cause and detail (no fix round). */
  person: { cause: VerificationCause; detail: string } | null;
  /** Why it is pending, for the check's detail; null otherwise. */
  pendingWhy: string | null;
}

const PASSED = new Set(["success"]);
const NOT_FAILED = new Set(["success", "neutral", "skipped"]);

/** Whether a check run or status failed. Its own status never counts. */
function failures(i: HeadChecks): string[] {
  return [
    ...i.runs
      .filter((r) => r.status === "completed" && !NOT_FAILED.has(r.conclusion ?? ""))
      .map((r) => r.name),
    ...i.statuses
      .filter((s) => s.context !== VERIFICATION_STATUS_CONTEXT)
      .filter((s) => s.state === "failure" || s.state === "error")
      .map((s) => s.context),
  ];
}

function pending(i: HeadChecks): boolean {
  return (
    i.runs.some((r) => r.status !== "completed") ||
    i.statuses.some((s) => s.context !== VERIFICATION_STATUS_CONTEXT && s.state === "pending")
  );
}

/**
 * How a listed name reported on the head: passed, failed, skipped, or not at all (a neutral
 * run counts as not at all).
 */
function reportOf(i: CiInput, name: string): "passed" | "failed" | "skipped" | "missing" {
  const actionsOnly = i.listedSource === "merged_prs";
  const runs = i.runs.filter(
    (r) =>
      r.name === name && r.status === "completed" && (!actionsOnly || r.app === "github-actions"),
  );
  const statuses = actionsOnly ? [] : i.statuses.filter((s) => s.context === name);
  if (
    runs.some((r) => PASSED.has(r.conclusion ?? "")) ||
    statuses.some((s) => s.state === "success")
  ) {
    return "passed";
  }
  if (
    runs.some((r) => !NOT_FAILED.has(r.conclusion ?? "")) ||
    statuses.some((s) => s.state === "failure" || s.state === "error")
  ) {
    return "failed";
  }
  if (runs.length > 0 && runs.every((r) => r.conclusion === "skipped")) return "skipped";
  return "missing";
}

/** Whether a check run of this listed name is queued or running on the head. */
function startedListed(i: CiInput, name: string): boolean {
  const actionsOnly = i.listedSource === "merged_prs";
  return (
    i.runs.some(
      (r) =>
        r.name === name && r.status !== "completed" && (!actionsOnly || r.app === "github-actions"),
    ) ||
    (!actionsOnly && i.statuses.some((s) => s.context === name && s.state === "pending"))
  );
}

/**
 * Listed checks with no report and no run under way on the head. A missing one decides CI's
 * pending reason and its escalation (`ci_not_started` after the grace); anything else still
 * running, listed or not, may only add to the detail, never replace it.
 */
function missingListed(i: CiInput, listed: readonly string[], failed: string[]): CiResult | null {
  const missing = listed.filter((n) => reportOf(i, n) === "missing" && !startedListed(i, n));
  if (missing.length === 0) return null;
  const also = [
    ...(failed.length > 0 ? [`failing: ${failed.join(", ")}`] : []),
    ...(pending(i) ? ["other checks still running"] : []),
  ];
  const detail = `Listed CI checks didn't report on this head: ${missing.join(", ")}${also.length ? ` (${also.join("; ")})` : ""}`;
  return {
    state: "pending",
    failed,
    pendingWhy: detail,
    person: i.nowMs - i.firstSeenMs >= i.graceMs ? { cause: "ci_not_started", detail } : null,
  };
}

export function computeCi(i: CiInput): CiResult {
  const failed = failures(i);
  const waited = i.nowMs - i.firstSeenMs;
  const listed = i.listed ?? [];
  if (failed.length > 0) {
    // A failure beside a listed check that never reported waits for it like any missing check,
    // then asks a person (`ci_not_started`): a fix round now would leave it unreported.
    return (
      missingListed(i, listed, failed) ?? {
        state: "failure",
        failed,
        person: null,
        pendingWhy: null,
      }
    );
  }
  if (listed.length === 0) {
    const detail = "CI checks not confirmed: confirm the project's CI check names first";
    return {
      state: "pending",
      failed,
      pendingWhy: detail,
      person: waited >= i.graceMs ? { cause: "ci_unconfirmed", detail } : null,
    };
  }
  const absent = missingListed(i, listed, failed);
  if (absent) return absent;
  if (pending(i)) {
    const stuck = waited >= i.pendingMinutes * 60_000;
    return {
      state: "pending",
      failed,
      pendingWhy: "CI is running",
      person: stuck
        ? { cause: "ci_stuck", detail: `CI still running after ${i.pendingMinutes} minutes` }
        : null,
    };
  }
  // Nothing runs and no listed check is missing (`missingListed` above): every one reported.
  const passed = listed.filter((name) => reportOf(i, name) === "passed");
  // Every listed check reported, and every one was skipped: no CI ran (the factory's `none`).
  if (passed.length === 0) return { state: "none", failed, person: null, pendingWhy: null };
  return { state: "success", failed, person: null, pendingWhy: null };
}

/**
 * The CI check names to list for a project (§3.2, "How the list is filled"): the check runs
 * GitHub Actions reported on the heads of recently merged pull requests, de-duplicated in order.
 */
export function ciNamesFromMerged(heads: readonly HeadChecks[]): string[] {
  const names: string[] = [];
  for (const head of heads) {
    for (const run of head.runs) {
      if (run.app === "github-actions" && !names.includes(run.name)) names.push(run.name);
    }
  }
  return names.slice(0, 100);
}
