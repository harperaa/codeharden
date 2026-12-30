import { type GitHubPrRef, type GithubIssue, isLocalGitProject } from "@codeden/contracts";
import * as onGithub from "./on-github";
import * as here from "./on-this-computer";

/**
 * What the place the app's work is kept says itself (§13): GitHub, or this computer when the person
 * keeps it here. Which one is asked again every time, since they can connect GitHub at any point.
 */
export type WorkRecordDeps = here.OnThisComputer & { github: onGithub.OnGithub };

export class WorkRecord {
  /** Commits don't change, so whether one is in another is asked once. */
  private readonly known = new Map<string, boolean>();

  constructor(private readonly deps: WorkRecordDeps) {}

  private isHere(projectId: string): boolean {
    return isLocalGitProject(this.deps.projects.get(projectId));
  }

  /** The issue with this mark in its text, for a request whose filing may have been cut off. */
  markedIssue(projectId: string, mark: string): Promise<GithubIssue | undefined> {
    return this.isHere(projectId)
      ? here.markedIssue(this.deps, projectId, mark)
      : onGithub.markedIssue(this.deps.github, projectId, mark);
  }

  /**
   * Whether the commit an app was started from has a merge in it: that one itself, or a later one.
   * Never told by the time that has passed.
   */
  async isMergeIn(
    projectId: string,
    runs: string | null,
    { mergeSha, pr }: { mergeSha: string | null; pr: GitHubPrRef | null },
  ): Promise<boolean> {
    const merge = mergeSha ?? pr?.url;
    if (!runs || !merge) return false;
    if (runs === mergeSha) return true;
    const pair = `${merge} ${runs}`;
    const known = this.known.get(pair);
    if (known !== undefined) return known;
    try {
      const commit = mergeSha ?? (pr && (await this.mergeCommit(projectId, pr.number)));
      if (!commit) return false;
      const at = { commit, branch: runs };
      const isIn = this.isHere(projectId)
        ? await here.hasCommit(this.deps, projectId, at)
        : await onGithub.hasCommit(this.deps.github, projectId, at);
      this.known.set(pair, isIn);
      return isIn;
    } catch {
      // No answer: not known, so not said. The next look asks again.
      return false;
    }
  }

  /** A person who merges it themselves leaves no commit with the factory's own record of it. */
  private mergeCommit(projectId: string, number: number): Promise<string | null> {
    return this.isHere(projectId)
      ? here.mergeCommit(this.deps, projectId, number)
      : onGithub.mergeCommit(this.deps.github, projectId, number);
  }
}
