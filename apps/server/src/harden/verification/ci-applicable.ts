import { errorMessage } from "../../services/errors";
import type { ActiveRun } from "./active-run";
import type { HeadChecks } from "./ci";
import { notApplicableChecks } from "./ci-filters";
import type { VerificationPorts } from "./ports";

/**
 * The listed CI checks that don't apply to the run's pull request (issue #227): those with no
 * report of their name on the head whose workflow's path or branch filters keep it from running
 * for this pull request (`ci-filters.ts`). The workflow files at the head and at the base branch
 * are read only when a listed name has no report, and kept on the run for that base branch.
 * Anything that can't be read leaves every check required: a failed read is logged, isn't kept,
 * and is tried again on the next step.
 */
export async function ciNotApplicable(
  ports: Pick<VerificationPorts, "log"> & {
    github: Pick<VerificationPorts["github"], "workflowFiles">;
  },
  a: Pick<ActiveRun, "pr" | "baseBranch" | "ciWorkflows"> & {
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
  try {
    if (a.ciWorkflows?.base !== a.baseBranch) {
      const { projectId, headSha } = a.run;
      const base = a.baseBranch;
      const refs = await Promise.all([read(projectId, headSha), read(projectId, base)]);
      a.ciWorkflows = { base, refs };
    }
    return notApplicableChecks({
      names,
      refs: a.ciWorkflows.refs,
      paths: [...pr.files, ...(pr.renamedFrom ?? [])],
      // GitHub's count says whether its file list is whole; without it, it isn't known to be.
      complete: pr.changedFiles !== undefined && pr.changedFiles <= pr.files.length,
      baseBranch: a.baseBranch,
      headBranch: pr.headBranch,
    });
  } catch (error) {
    ports.log(`verification: #${a.run.prNumber}: workflow filters: ${errorMessage(error)}`);
    return [];
  }
}
