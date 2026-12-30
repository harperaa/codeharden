import type { MergeCheck } from "@codeden/contracts";
import { errorMessage } from "../../services/errors";
import type { ActiveRun } from "./active-run";
import type { CiResult } from "./ci";
import type { VerificationPorts } from "./ports";

/**
 * CI on a pull request that conflicts with its base branch. GitHub starts no CI on one, so a
 * listed check that never reported is no fault of CI's and nothing a person has to look at: the
 * author merges the base branch in. After the CI start grace `ci` then fails with cause
 * `conflict`, which a fix round carries like any other failure (a requested run just ends
 * `failed`). GitHub is asked again on every look, so a conflict seen when the run started and
 * gone since never holds the run.
 */

const CONFLICTS = "Merge conflicts with ";

/** Whether this `ci` failure is the conflict's (`causeOf`). */
export function isConflictCheck(check: Pick<MergeCheck, "detail">): boolean {
  return (check.detail ?? "").startsWith(CONFLICTS);
}

/**
 * What the `ci` check says instead, when a conflict is why CI isn't decided: `fail` once GitHub
 * confirms it for this head, `pending` while GitHub is still computing it (for one more grace
 * period), null when CI is judged as usual. Refreshes `a.pr.mergeable`, so call it before the
 * checks are evaluated.
 */
export async function ciConflict(
  ports: VerificationPorts,
  a: ActiveRun,
  ci: CiResult,
  nowMs: number,
): Promise<Pick<MergeCheck, "state" | "detail"> | null> {
  const waited = nowMs - a.firstSeenMs;
  const missing = ci.person?.cause === "ci_not_started";
  const pr = a.pr;
  if (!pr || waited < ports.ciGraceMs || ci.state === "failure") return null;
  if (!missing && pr.mergeable !== "conflicting") return null;
  const now = await ports.github
    .mergeability(a.run.projectId, a.run.prNumber)
    .catch((error: unknown) => {
      ports.log(`verification: #${a.run.prNumber}: mergeability: ${errorMessage(error)}`);
      return null;
    });
  // A newer head's answer isn't this run's; the next step sees the push.
  const known = now?.headSha === a.run.headSha && now.mergeable !== "unknown";
  if (known) a.pr = { ...pr, mergeable: now.mergeable };
  else if (waited < 2 * ports.ciGraceMs) {
    return { state: "pending", detail: "Waiting for GitHub to say whether it conflicts" };
  }
  if (a.pr?.mergeable !== "conflicting") return null;
  const base = `\`${a.baseBranch}\``;
  const why = missing && ci.person ? ` ${ci.person.detail}.` : "";
  return {
    state: "fail",
    detail: `${CONFLICTS}${base}: GitHub starts no CI until they are resolved.${why} Merge \`origin/${a.baseBranch}\` into the branch, resolve the conflicts and push.`,
  };
}
