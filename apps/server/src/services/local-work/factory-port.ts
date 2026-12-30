import type { GitHubIssueRef, GitHubPrRef, GithubPr, Project } from "@codeden/contracts";
import { isLocalWorkUrl, LOCAL_WORK_AUTHOR } from "@codeden/contracts";
import { conflict, ServiceError } from "../errors";
import type { CiExpectation } from "../factory/ci-policy";
import type { FactoryGithub, FactoryPr, MainHead } from "../factory/github-port";
import { EVIDENCE_HEADING } from "../github/evidence";
import { defaultBranchOf } from "./changes";
import type { LocalWork } from "./service";

const refOf = ({ number, url, state, title }: GithubPr): GitHubPrRef => ({
  number,
  url,
  state,
  title,
});

const failedNames = (pr: Pick<GithubPr, "checks">): string[] =>
  pr.checks.checks
    .filter((c) => c.conclusion && !["success", "skipped"].includes(c.conclusion))
    .map((c) => c.name);

/** Checks of the default branch itself, asked for by nobody's change. */
const MAIN = "main";

/**
 * What the factory asks of GitHub, answered from this computer for a project without a repository
 * there (§9, Local projects). The loop doesn't know the difference; three answers follow from how
 * local changes are checked, already merged into the default branch as it is now:
 *
 * - a change is never behind that branch, so nothing has to be brought up to date first;
 * - its checks turn pending by themselves when the branch moves, and run again;
 * - what was merged passed as it is, so no merge has to be watched, or reverted.
 */
export class LocalFactoryPort implements FactoryGithub {
  constructor(
    private readonly work: LocalWork,
    /** Saves the vision to the default branch, where new worktrees find it. */
    private readonly commitVision: (project: Project, path: string) => Promise<void>,
  ) {}

  private project(projectId: string): Project {
    const project = this.work.projectOf(projectId);
    if (project) return project;
    throw conflict("This project doesn't keep its work on this computer", "not_local");
  }

  canRun(projectId: string): boolean {
    return this.work.projectOf(projectId) !== null;
  }

  blockedBy(): string | null {
    return this.work.blockedBy();
  }

  async viewerLogin(): Promise<string> {
    return LOCAL_WORK_AUTHOR;
  }

  /** Nobody else can file or say anything here: all of it is the person's, or done for them. */
  async issueAuthor(projectId: string, number: number) {
    const { author } = this.work.items.get(projectId, number);
    return { login: author, association: "owner" as const };
  }

  async commenters(projectId: string, number: number) {
    return this.work.store
      .comments(projectId, number)
      .map(({ author }) => ({ login: author, association: "owner" as const }));
  }

  async createIssue(
    projectId: string,
    req: { title: string; body: string; labels: string[] },
  ): Promise<GitHubIssueRef> {
    const { number, url, title } = this.work.items.create(projectId, req);
    return { number, url, title };
  }

  async labelIssue(projectId: string, number: number, add: string[]): Promise<void> {
    this.work.items.label(projectId, number, { add, remove: [] });
  }

  async unlabelIssue(projectId: string, number: number, remove: string[]): Promise<void> {
    this.work.items.label(projectId, number, { add: [], remove });
  }

  async comment(projectId: string, number: number, body: string): Promise<void> {
    this.work.items.comment(projectId, number, body, "codeden");
  }

  openIssues(projectId: string) {
    return this.work.rows.issues(projectId, "open", 200).filter((i) => isLocalWorkUrl(i.url));
  }

  issue(projectId: string, number: number) {
    return this.work.rows.issue(projectId, number) ?? null;
  }

  prRef(projectId: string, number: number): GitHubPrRef | null {
    const pr = this.work.rows.pr(projectId, number);
    return pr ? refOf(pr) : null;
  }

  mergedPrClosing(projectId: string, issueNumber: number): GitHubPrRef | null {
    const pr = this.work.rows
      .prs(projectId, "closed", 200)
      .find((p) => p.state === "merged" && p.linkedIssues.includes(issueNumber));
    return pr ? refOf(pr) : null;
  }

  prForSession(projectId: string, sessionId: string, branch: string | null): GitHubPrRef | null {
    const pr = this.work.rows
      .prs(projectId, "all", 200)
      .find((p) => p.sessionId === sessionId || (branch !== null && p.headBranch === branch));
    return pr ? refOf(pr) : null;
  }

  async ciExpectation(projectId: string): Promise<CiExpectation> {
    const project = this.project(projectId);
    const tip = await this.work.git.branch(project.path, defaultBranchOf(project));
    const commands = await this.work.checks.commandsAt(project, tip);
    return commands.length > 0 ? "configured" : "absent";
  }

  async prDetails(projectId: string, number: number): Promise<FactoryPr> {
    const project = this.project(projectId);
    const { changes, checks } = this.work;
    const { pr, tree, details, diffKey, problem: list } = await changes.read(project, number);
    const isPending = pr.checks.state === "pending";
    const problem = tree && (list ?? (isPending ? checks.problem(projectId, tree) : null));
    if (problem) throw new ServiceError(502, "local_checks_failed", problem);
    const { files } = details;
    return {
      ref: refOf(pr),
      title: pr.title,
      body: details.body,
      headSha: pr.headSha,
      headBranch: pr.headBranch,
      baseBranch: pr.baseBranch,
      reportedChecks: pr.checks.total,
      checks: pr.checks.state,
      failedChecks: failedNames(pr),
      mergeable: pr.mergeable,
      mergeState: details.mergeState ?? "unknown",
      additions: details.additions,
      deletions: details.deletions,
      changedFiles: details.changedFiles,
      files: files.map((f) => f.path),
      renamedFrom: files.flatMap((f) => (f.previousPath ? [f.previousPath] : [])),
      fileLines: files.map(({ path, previousPath, additions, deletions }) => ({
        path,
        ...(previousPath ? { previousPath } : {}),
        lines: additions + deletions,
      })),
      diffKey,
    };
  }

  async evidence(projectId: string, prNumber: number, issueNumber: number | null) {
    const found = { screenshots: false, testOutput: false };
    for (const number of [prNumber, ...(issueNumber ? [issueNumber] : [])]) {
      for (const { body } of this.work.store.comments(projectId, number)) {
        if (!body.startsWith(EVIDENCE_HEADING)) continue;
        if (/!\[[^\]]*\]\(\/api\/artifacts\//.test(body)) found.screenshots = true;
        if (body.includes("<summary>Test output</summary>")) found.testOutput = true;
      }
    }
    return found;
  }

  async merge(projectId: string, number: number, opts: { sha: string | null; title: string }) {
    const { sha } = await this.work.merges.merge(this.project(projectId), number, {
      ...opts,
      by: "factory",
    });
    return { merged: true, sha };
  }

  /** What merged passed its checks as it is, or the project has none: nothing is left to wait for. */
  async commitChecks() {
    return "success" as const;
  }

  async failedChecks(projectId: string, sha: string): Promise<string[]> {
    return (await this.headAt(this.project(projectId), sha)).failed;
  }

  /** The default branch, checked too when nobody checked it as it is: a commit of the person's. */
  async mainHead(projectId: string): Promise<MainHead> {
    const project = this.project(projectId);
    const { git, checks } = this.work;
    const sha = await git.branch(project.path, defaultBranchOf(project));
    const head = await this.headAt(project, sha);
    if (head.checks !== "pending") return head;
    const tree = await git.tree(project.path, sha);
    const commands = await checks.commandsAt(project, sha);
    checks.request(project, { asker: MAIN, tree, commands, commit: async () => sha });
    return head;
  }

  async mainHeadAt(projectId: string, at: string): Promise<MainHead | null> {
    const project = this.project(projectId);
    const sha = await this.work.git.commitAt(project.path, defaultBranchOf(project), at);
    return sha ? this.headAt(project, sha) : null;
  }

  private async headAt(project: Project, sha: string): Promise<MainHead> {
    const { git, checks } = this.work;
    const commands = await checks.commandsAt(project, sha);
    const found = checks.state(project, await git.tree(project.path, sha), commands);
    return { sha, checks: found.state, failed: failedNames({ checks: found }) };
  }

  async behindBy(): Promise<number> {
    return 0;
  }

  async mainSince() {
    return { behind: 0, files: [], complete: true };
  }

  async updateBranch(): Promise<void> {
    throw new ServiceError(
      422,
      "github_validation",
      "Already checked on top of the default branch",
    );
  }

  async closePr(projectId: string, number: number, comment: string): Promise<void> {
    this.work.items.comment(projectId, number, comment, "codeden");
    this.work.changes.close(this.project(projectId), number);
  }

  /** Never asked for: no merge here is found broken afterwards (`commitChecks`). */
  async revertMerge(): Promise<null> {
    return null;
  }

  async revertMatches(): Promise<boolean> {
    return false;
  }

  async shareVision(projectId: string, path: string): Promise<null> {
    await this.commitVision(this.project(projectId), path);
    return null;
  }

  /** What failed on a change's last checks, with the end of its output, for its agent. */
  async failureOutput(projectId: string, number: number): Promise<string | null> {
    const results = await this.work.checkResults(this.project(projectId), number);
    const failed = results.filter((r) => !r.passed);
    if (failed.length === 0) return null;
    return failed
      .map((r) => {
        const how = r.timedOut
          ? "took too long and was stopped"
          : `ended with ${r.exitCode ?? "?"}`;
        return `\`${r.command}\` ${how}:\n~~~~\n${r.output.trim().slice(-3_000) || "(no output)"}\n~~~~`;
      })
      .join("\n\n");
  }
}
