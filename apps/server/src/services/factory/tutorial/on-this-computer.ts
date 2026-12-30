import type { GithubIssue } from "@codeden/contracts";
import { ServiceError } from "../../errors";
import type { Exec } from "../../exec";
import type { GithubService } from "../../github/github-service";
import type { ProjectService } from "../../projects/project-service";
import { git, reasonOf, runGit } from "../setup-git";

/**
 * The same questions as in `on-github.ts`, for an app whose work is kept on this computer (§9,
 * Local projects): the project's own repository and CodeDen's own records answer them.
 */
export interface OnThisComputer {
  exec: Exec;
  projects: Pick<ProjectService, "get">;
  github: Pick<GithubService, "listIssues">;
}

/** Whether this branch, or this commit's history, has the commit. */
export async function hasCommit(
  { exec, projects }: OnThisComputer,
  projectId: string,
  { commit, branch }: { commit: string; branch: string },
): Promise<boolean> {
  const ask = ["merge-base", "--is-ancestor", commit, branch];
  const result = await runGit(exec, projects.get(projectId).path, ask);
  // Anything else is no answer, which isn't "no".
  if (result.code !== 0 && result.code !== 1)
    throw new ServiceError(502, "git_failed", reasonOf(result));
  return result.code === 0;
}

/** The commit a pull request was merged as, by the number each merge here carries. */
export async function mergeCommit(
  { exec, projects }: OnThisComputer,
  projectId: string,
  number: number,
): Promise<string | null> {
  const { path, defaultBranch } = projects.get(projectId);
  const branch = `refs/heads/${defaultBranch ?? "main"}`;
  // The first one: undoing it later is a commit with the same number.
  const find = ["log", "--reverse", "--format=%H", `--grep=^CodeDen-Change: ${number}$`, branch];
  const [first = ""] = (await git(exec, path, [...find, "--"])).split("\n");
  return first || null;
}

/** The issue with this mark in its text. */
export async function markedIssue(
  { github }: OnThisComputer,
  projectId: string,
  mark: string,
): Promise<GithubIssue | undefined> {
  const all = await github.listIssues(projectId, { state: "all" });
  return all.find((i) => i.body?.includes(mark));
}
