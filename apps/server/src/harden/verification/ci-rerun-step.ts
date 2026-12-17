import { errorMessage } from "../../services/errors";
import type { ActiveRun } from "./active-run";
import type { CiResult, HeadChecks } from "./ci";
import { CI_RERUN_PENDING, ciFlakyItems, decideCiRerun } from "./ci-rerun";
import type { VerificationPorts } from "./ports";

/**
 * One step's CI result with the re-run rule applied (`ci-rerun.ts`): a failure that the rule
 * re-runs reads as pending, and a pass after a re-run carries the flaky job names. An outside
 * pull request's CI is never re-run (its code would run in the project's CI again), and without
 * the GitHub calls (a port that has none) nothing changes.
 */
export async function ciWithRerun(
  ports: VerificationPorts,
  a: ActiveRun,
  ci: CiResult,
  head: HeadChecks,
  nowMs: number,
): Promise<{ ci: CiResult; flaky: string[] }> {
  const gh = ports.github;
  if (a.outside || !gh.workflowRuns || !gh.rerunFailedJobs) return { ci, flaky: [] };
  if (ci.state !== "failure" && ci.state !== "success") return { ci, flaky: [] };
  const { projectId, headSha, prNumber } = a.run;
  const workflowRuns = await gh.workflowRuns(projectId, headSha);
  if (ci.state === "success") return { ci, flaky: ciFlakyItems(workflowRuns, a.ciRerun) };
  const decision = decideCiRerun({ ci, head, workflowRuns, asked: a.ciRerun, nowMs });
  if (decision.kind === "none") return { ci, flaky: [] };
  if (decision.kind === "rerun") {
    const refused: string[] = [];
    for (const id of decision.runIds) {
      await gh.rerunFailedJobs(projectId, id).catch((error: unknown) => {
        refused.push(errorMessage(error));
      });
    }
    // Every request refused: nothing re-runs, so the failure stands (and isn't asked again).
    const allRefused = refused.length === decision.runIds.length;
    a.ciRerun = {
      names: decision.names,
      atMs: nowMs,
      ...(allRefused ? { refused: refused[0] ?? "refused" } : {}),
    };
    if (allRefused) {
      ports.log(`verification: #${prNumber}: CI's failed jobs couldn't be re-run: ${refused[0]}`);
      return { ci, flaky: [] };
    }
    ports.log(
      `verification: #${prNumber}: re-running CI's failed jobs once on ${headSha.slice(0, 7)}`,
    );
  }
  return {
    ci: { state: "pending", failed: [], person: null, pendingWhy: CI_RERUN_PENDING },
    flaky: [],
  };
}
