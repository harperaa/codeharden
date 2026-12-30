import type { GitHubPrRef, GithubIssue } from "@codeden/contracts";
import { ServiceError } from "../../errors";
import type { GithubService } from "../../github/github-service";

/**
 * What GitHub itself says, for the steps of the tutorial (§13) that must not go by CodeDen's own
 * copy: a push or a request may have been cut off between the two.
 */
export type OnGithub = Pick<GithubService, "client" | "githubRepo" | "getIssue">;

/** An unknown branch or commit, or a repository that is still empty. */
const NOT_THERE = new Set(["github_not_found", "github_conflict", "github_validation"]);

/** Whether this branch of the project's repository, or this commit's history, has the commit. */
export async function hasCommit(
  github: OnGithub,
  projectId: string,
  { commit, branch }: { commit: string; branch: string },
): Promise<boolean> {
  const { owner, repo } = github.githubRepo(projectId);
  const basehead = `${commit}...${branch}`;
  try {
    const { data } = await github.client.run((o) =>
      o.rest.repos.compareCommitsWithBasehead({ owner, repo, basehead, per_page: 1 }),
    );
    return data.status === "identical" || data.status === "ahead";
  } catch (error) {
    if (error instanceof ServiceError && NOT_THERE.has(error.code)) return false;
    throw error;
  }
}

/**
 * Whether the commit an app was started from has a merge in it: that one itself, or a later one.
 * Never told by the time that has passed. Commits don't change, so each pair is asked once.
 */
export class Merges {
  private readonly known = new Map<string, boolean>();

  constructor(private readonly github: OnGithub) {}

  async isIn(
    projectId: string,
    runs: string | null,
    { mergeSha, pr }: { mergeSha: string | null; pr: GitHubPrRef | null },
  ): Promise<boolean> {
    if (!runs || !pr) return false;
    if (runs === mergeSha) return true;
    const pair = `${pr.url} ${mergeSha} ${runs}`;
    const known = this.known.get(pair);
    if (known !== undefined) return known;
    try {
      // A person who merges it on GitHub leaves no commit here.
      const commit = mergeSha ?? (await mergeCommit(this.github, projectId, pr.number));
      if (!commit) return false;
      const isIn = await hasCommit(this.github, projectId, { commit, branch: runs });
      this.known.set(pair, isIn);
      return isIn;
    } catch {
      // GitHub didn't answer: not known, so not said. The next look asks again.
      return false;
    }
  }
}

/** The commit a pull request was merged as; null while it isn't, or when GitHub doesn't say. */
async function mergeCommit(
  github: OnGithub,
  projectId: string,
  number: number,
): Promise<string | null> {
  const { owner, repo } = github.githubRepo(projectId);
  const { data } = await github.client.run((o) =>
    o.rest.pulls.get({ owner, repo, pull_number: number }),
  );
  return data.merged ? data.merge_commit_sha : null;
}

/** The issue with this mark in its text, among the newest ones there; also kept here from now on. */
export async function markedIssue(
  github: OnGithub,
  projectId: string,
  mark: string,
): Promise<GithubIssue | undefined> {
  const { owner, repo } = github.githubRepo(projectId);
  const { data } = await github.client.run((o) =>
    o.rest.issues.listForRepo({ owner, repo, state: "all", sort: "created", per_page: 100 }),
  );
  const found = data.find((i) => !i.pull_request && i.body?.includes(mark));
  return found && github.getIssue(projectId, found.number);
}
