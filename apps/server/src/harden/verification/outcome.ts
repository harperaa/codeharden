import type {
  MergeCheck,
  ReviewVerdict,
  VerificationCause,
  VerificationCheckName,
  VerificationProjectSettings,
} from "@codeden/contracts";
import { type ChecksOutcome, notAuthorFixable } from "../../services/factory/checks";
import type { ActiveRun } from "./active-run";
import { isConflictCheck } from "./ci-conflict";

/**
 * What a run's checks add up to, and why each failed (`docs/codeharden-verification-design.md`
 * §3.1 step 4, §3.3 "Causes"). Pure.
 */

/** A check of a run: the factory's merge checks, plus `local_tests` (phase 4b). */
export type RunCheck = Omit<MergeCheck, "name"> & { name: VerificationCheckName };

/** The factory's order: escalate, then fail, then pending, then pass. */
export function outcomeOf(checks: readonly RunCheck[]): ChecksOutcome {
  if (checks.some((c) => c.escalate)) return "escalate";
  if (checks.some((c) => c.state === "fail")) return "fail";
  if (checks.some((c) => c.state === "pending")) return "pending";
  return "pass";
}

/**
 * Whether a failed check says nothing about the change: what would have judged it wasn't there (no
 * CI reported, no provider could review). Such a run ends `not_verified`; there is nothing for a
 * person to decide about the change. Never on an alert run: its head failed on something found.
 * Never for `ci` when a CI check failed on the head (`failedCi`), whatever else didn't report.
 */
export function wasUnavailable(
  c: RunCheck,
  a: Pick<ActiveRun, "run" | "verdict" | "reviewPerson">,
  failedCi: readonly string[],
): boolean {
  if (c.state !== "fail" || a.run.trigger === "alert") return false;
  if (c.name === "ci") {
    if (failedCi.length > 0) return false;
    return !isConflictCheck(c) && (!!c.escalate || notAuthorFixable(c as MergeCheck));
  }
  if (c.name === "local_tests") return !!c.escalate;
  if (c.name !== "review" || a.verdict || !c.escalate) return false;
  const cause = a.reviewPerson?.cause;
  return cause === "provider_unavailable" || cause === "reviewer_stalled";
}

/** The `security` detail when an outside pull request's audit was skipped and nothing was found. */
export const SKIPPED_AUDIT_PASS =
  "Audit skipped: an outside pull request's dependencies aren't installed here; the reviewer found no security concerns";

/**
 * The `security` check when the audit was skipped (§3.1 step 4). The caller passes
 * `auditConfigured: true, audit: null` to `evaluateChecks`, which leaves `security` pending
 * ("Audit not run yet"); this rewrites that one check from the review alone (concerns: fail; no
 * verdict yet: pending; otherwise pass) and recomputes the outcome in the factory's order.
 */
export function withSkippedAudit(
  checks: readonly MergeCheck[],
  review: ReviewVerdict | null,
  reason: string,
): { checks: MergeCheck[]; outcome: ChecksOutcome } {
  const out = checks.map((c): MergeCheck => {
    if (c.name !== "security") return c;
    const concerns = review?.security.concerns ?? [];
    if (concerns.length > 0) {
      return { ...c, state: "fail", detail: `Reviewer: ${concerns.join("; ")} (${reason})` };
    }
    if (!review) {
      return {
        ...c,
        state: "pending",
        detail: `Waiting for the reviewer's security pass (${reason})`,
      };
    }
    return { ...c, state: "pass", detail: `${SKIPPED_AUDIT_PASS} (${reason})` };
  });
  return { checks: out, outcome: outcomeOf(out) };
}

/** The cause of a failed check, set by code (§3.3); null for a check that didn't fail. */
export function causeOf(
  check: RunCheck,
  ctx: {
    review: ReviewVerdict | null;
    failedCi: readonly string[];
    ciCauseNames: VerificationProjectSettings["ciCauseNames"];
  },
): VerificationCause | null {
  if (check.state !== "fail") return null;
  switch (check.name) {
    case "protected_paths":
      return "protected_path";
    case "size":
      return "oversize";
    case "test_results":
      return "missing_test_results";
    case "ui_evidence":
      return "missing_ui_evidence";
    case "local_tests":
      return "test_failure";
    case "ci":
      if (isConflictCheck(check)) return "conflict";
      if (notAuthorFixable(check as MergeCheck)) return "ci_not_started";
      return ciCause(ctx.failedCi, ctx.ciCauseNames);
    case "tests":
      return "missing_tests";
    case "security":
      return (check.detail ?? "").startsWith("Audit failed")
        ? "vulnerable_dependency"
        : "security_concern";
    case "review": {
      const r = ctx.review;
      if (r?.criteria.some((c) => !c.met)) return "criterion_unmet";
      if (r && !r.vision.aligned) return "vision";
      return "other";
    }
  }
}

/** The first cause whose words appear in a failed CI check's name; else `ci_other`. */
export function ciCause(
  failed: readonly string[],
  names: VerificationProjectSettings["ciCauseNames"],
): VerificationCause {
  for (const [cause, words] of Object.entries(names) as [VerificationCause, string[]][]) {
    if (failed.some((n) => words.some((w) => n.toLowerCase().includes(w.toLowerCase())))) {
      return cause;
    }
  }
  return "ci_other";
}
