import type {
  ChecksState,
  VerificationCause,
  VerificationCiChecksSource,
} from "@codeden/contracts";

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
  /** That app's id (GitHub Actions is 15368); null or absent when unknown. */
  appId?: number | null;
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
   * check that was expected; a required check from branch protection that names its app counts
   * only that app's runs (`listedAppIds`); other names count any run or status of that name.
   */
  listedSource?: VerificationCiChecksSource | null;
  /** `branch_protection` only: the app id each name must come from (`VerificationCiChecks.appIds`). */
  listedAppIds?: Readonly<Record<string, number>> | null;
  /**
   * Listed names whose workflow is filtered by path or branch and doesn't run for this pull
   * request (`ci-filters.ts`): one that didn't report doesn't apply, and isn't waited for. One
   * that did report still counts like any other.
   */
  notApplicable?: readonly string[] | null;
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
 * Which reports may stand for a listed name: names filled from merged pull requests take only
 * GitHub Actions runs, a required check that names its app only that app's runs (no commit
 * status), any other name any run or status.
 */
function publisherOf(i: CiInput, name: string): (r: HeadCheckRun) => boolean {
  if (i.listedSource === "merged_prs") return (r) => r.app === "github-actions";
  const appId = boundApp(i, name);
  if (appId !== undefined) return (r) => r.appId === appId;
  return () => true;
}

/** The app a `branch_protection` name is bound to; own keys only (`constructor` is a name). */
function boundApp(i: CiInput, name: string): number | undefined {
  const ids = i.listedAppIds;
  if (i.listedSource !== "branch_protection" || !ids || !Object.hasOwn(ids, name)) return undefined;
  return ids[name];
}

/** Whether a commit status of the listed name may stand for it (see `publisherOf`). */
function statusesCount(i: CiInput, name: string): boolean {
  if (i.listedSource === "merged_prs") return false;
  return boundApp(i, name) === undefined;
}

/**
 * How a listed name reported on the head: passed, failed, skipped, or not at all (a neutral
 * run counts as not at all).
 */
function reportOf(i: CiInput, name: string): "passed" | "failed" | "skipped" | "missing" {
  const from = publisherOf(i, name);
  const runs = i.runs.filter((r) => r.name === name && r.status === "completed" && from(r));
  const statuses = statusesCount(i, name) ? i.statuses.filter((s) => s.context === name) : [];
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
  const from = publisherOf(i, name);
  return (
    i.runs.some((r) => r.name === name && r.status !== "completed" && from(r)) ||
    (statusesCount(i, name) && i.statuses.some((s) => s.context === name && s.state === "pending"))
  );
}

/**
 * Listed checks with no report and no run under way on the head, except those whose workflow's
 * filters keep it from running for this pull request (`notApplicable`). A missing one decides CI's
 * pending reason and its escalation (`ci_not_started` after the grace); anything else still
 * running, listed or not, may only add to the detail, never replace it.
 */
function missingListed(i: CiInput, listed: readonly string[], failed: string[]): CiResult | null {
  const filtered = new Set(i.notApplicable ?? []);
  const missing = listed.filter(
    (n) => reportOf(i, n) === "missing" && !startedListed(i, n) && !filtered.has(n),
  );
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
    // A failure beside a listed check that never reported waits for it like any missing check, so
    // one round carries both; after the grace the driver takes the failure the normal way.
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
  // Nothing runs and no listed check is missing (`missingListed` above): every one reported, or
  // doesn't apply to this pull request.
  const passed = listed.filter((name) => reportOf(i, name) === "passed");
  // Every listed check reported, and every one was skipped: no CI ran (the factory's `none`).
  if (passed.length === 0) return { state: "none", failed, person: null, pendingWhy: null };
  return { state: "success", failed, person: null, pendingWhy: null };
}

/**
 * The CI check names to list for a project when its default branch requires none (§3.2, "How
 * the list is filled"): the GitHub Actions checks that reported on the head of every one of the
 * recently merged pull requests, in the first head's order. A check that ran on only some of them
 * (a path-filtered or conditional workflow), or was skipped or neutral on one, isn't listed: it
 * would otherwise wait on every pull request it never runs for.
 */
export function ciNamesFromMerged(heads: readonly HeadChecks[]): string[] {
  const reported = (head: HeadChecks) =>
    new Set(
      head.runs
        .filter(
          (r) =>
            r.app === "github-actions" &&
            r.status === "completed" &&
            r.conclusion !== null &&
            r.conclusion !== "skipped" &&
            r.conclusion !== "neutral",
        )
        .map((r) => r.name),
    );
  const [first, ...rest] = heads.map(reported);
  if (!first) return [];
  return [...first].filter((name) => rest.every((names) => names.has(name))).slice(0, 100);
}
