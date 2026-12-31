import { errorMessage } from "../../services/errors";
import type { ActiveRun } from "./active-run";
import type { HeadChecks } from "./ci";
import type { VerificationPorts } from "./ports";

/** Whether a change may alter which workflows GitHub starts for it. */
export const changesWorkflows = (change: { paths: readonly string[]; complete: boolean }) =>
  !change.complete || change.paths.some((p) => p.startsWith(".github/workflows/"));

/**
 * The listed CI checks that don't apply to the run's pull request (issue #227): those with no
 * report of their name on the head whose workflow's path or branch filters keep it from running
 * for this pull request (`ci-filters.ts`, read through `ci-reader.ts`). The workflow files at the
 * head and at the base branch are read only when a listed name has no report, and kept on the run
 * for that base branch. For a pull request from outside (`outside`) only the base branch's are
 * read, and none is left out when it changes workflow files itself. Anything that can't be read
 * leaves every check required: a failed read is logged, isn't kept, and is tried again on the
 * next step.
 */
export async function ciNotApplicable(
  ports: Pick<VerificationPorts, "log" | "workflows"> & {
    github: Pick<VerificationPorts["github"], "workflowFiles">;
  },
  a: Pick<ActiveRun, "pr" | "baseBranch" | "ciWorkflows" | "outside"> & {
    run: Pick<ActiveRun["run"], "projectId" | "prNumber" | "headSha">;
    settings: Pick<ActiveRun["settings"], "ciChecks">;
  },
  head: HeadChecks,
): Promise<string[]> {
  const listed = a.settings.ciChecks?.names ?? [];
  const reported = new Set([
    ...head.runs.map((r) => r.name),
    ...head.statuses.map((s) => s.context),
  ]);
  const names = listed.filter((n) => !reported.has(n));
  const read = ports.github.workflowFiles?.bind(ports.github);
  const pr = a.pr;
  if (names.length === 0 || !read || !pr) return [];
  const change = {
    paths: [...pr.files, ...(pr.renamedFrom ?? [])],
    // GitHub's count says whether its file list is whole; without it, it isn't known to be.
    complete: pr.changedFiles !== undefined && pr.changedFiles <= pr.files.length,
  };
  if (a.outside && changesWorkflows(change)) return [];
  try {
    if (a.ciWorkflows?.base !== a.baseBranch) {
      const { projectId, headSha } = a.run;
      const base = a.baseBranch;
      const from = a.outside ? [base] : [headSha, base];
      a.ciWorkflows = { base, refs: await Promise.all(from.map((ref) => read(projectId, ref))) };
    }
    return await ports.workflows.notApplicable({
      ...change,
      names,
      refs: a.ciWorkflows.refs,
      baseBranch: a.baseBranch,
      headBranch: pr.headBranch,
    });
  } catch (error) {
    ports.log(`verification: #${a.run.prNumber}: workflow filters: ${errorMessage(error)}`);
    return [];
  }
}
