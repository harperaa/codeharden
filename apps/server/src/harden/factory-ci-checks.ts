import type { ChecksState, GithubCheck, GithubChecksSummary } from "@codeden/contracts";
import { VERIFICATION_STATUS_CONTEXT } from "./verification/ci";

/**
 * Factory CI on a pull request. A pending `CodeHarden verification` status is never running CI:
 * it waits for a review and can stay pending after every real check has passed. A failed one
 * still fails, as it does today. With only that pending status, CI is not reported yet.
 */

const PASSED = new Set(["success", "neutral", "skipped"]);

function pendingVerification(check: GithubCheck): boolean {
  return check.name === VERIFICATION_STATUS_CONTEXT && check.status !== "completed";
}

function failed(check: GithubCheck): boolean {
  return Boolean(check.conclusion && !PASSED.has(check.conclusion));
}

function stateOf(checks: GithubCheck[]): ChecksState {
  if (checks.length === 0) return "none";
  if (checks.some(failed)) return "failure";
  if (checks.some((c) => c.status !== "completed")) return "pending";
  return "success";
}

/** The factory's combined CI, with a pending verification status taken out. */
export function hardenFactoryPrChecks(summary: GithubChecksSummary): {
  reportedChecks: number;
  checks: ChecksState;
  failedChecks: string[];
} {
  const checks = summary.checks.filter((c) => !pendingVerification(c));
  const failedChecks = checks.filter(failed).map((c) => c.name);
  if (checks.length === summary.checks.length) {
    return { reportedChecks: summary.total, checks: summary.state, failedChecks };
  }
  return { reportedChecks: checks.length, checks: stateOf(checks), failedChecks };
}

/** The same rule for a commit's combined statuses and check runs (CI on main after a merge). */
export function hardenFactoryCommitChecks(
  states: Array<{ name: string; state: "success" | "failure" | "pending" }>,
): { state: ChecksState; failed: string[] } {
  const kept = states.filter(
    (s) => !(s.name === VERIFICATION_STATUS_CONTEXT && s.state === "pending"),
  );
  const failedNames = kept.filter((s) => s.state === "failure").map((s) => s.name);
  if (kept.length === 0) return { state: "none", failed: failedNames };
  if (failedNames.length > 0) return { state: "failure", failed: failedNames };
  if (kept.some((s) => s.state === "pending")) return { state: "pending", failed: failedNames };
  return { state: "success", failed: failedNames };
}
