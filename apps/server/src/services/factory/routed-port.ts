import type { FactoryGithub } from "./github-port";

/**
 * The factory's GitHub (§10.1) for every project: GitHub itself, or this computer for a project
 * whose work is kept here (`LocalFactoryPort`). Which one is asked again on every call, since a
 * project moves to GitHub once it has a repository there (`local-work/move.ts`).
 */
export class RoutedFactoryPort implements FactoryGithub {
  constructor(
    private readonly github: FactoryGithub,
    private readonly local: FactoryGithub,
  ) {}

  private of(projectId: string): FactoryGithub {
    return this.local.canRun(projectId) ? this.local : this.github;
  }

  canRun: FactoryGithub["canRun"] = (id) => this.of(id).canRun(id);
  blockedBy: NonNullable<FactoryGithub["blockedBy"]> = (id) => this.of(id).blockedBy?.(id) ?? null;
  viewerLogin: FactoryGithub["viewerLogin"] = (id) =>
    id ? this.of(id).viewerLogin(id) : this.github.viewerLogin();
  issueAuthor: FactoryGithub["issueAuthor"] = (id, n) => this.of(id).issueAuthor(id, n);
  commenters: FactoryGithub["commenters"] = (id, n, opts) => this.of(id).commenters(id, n, opts);
  createIssue: FactoryGithub["createIssue"] = (id, req) => this.of(id).createIssue(id, req);
  labelIssue: FactoryGithub["labelIssue"] = (id, n, l) => this.of(id).labelIssue(id, n, l);
  unlabelIssue: FactoryGithub["unlabelIssue"] = (id, n, l) => this.of(id).unlabelIssue(id, n, l);
  comment: FactoryGithub["comment"] = (id, n, body) => this.of(id).comment(id, n, body);
  openIssues: FactoryGithub["openIssues"] = (id) => this.of(id).openIssues(id);
  issue: FactoryGithub["issue"] = (id, n) => this.of(id).issue(id, n);
  prRef: FactoryGithub["prRef"] = (id, n) => this.of(id).prRef(id, n);
  mergedPrClosing: FactoryGithub["mergedPrClosing"] = (id, n) => this.of(id).mergedPrClosing(id, n);
  prForSession: FactoryGithub["prForSession"] = (id, s, b) => this.of(id).prForSession(id, s, b);
  ciExpectation: FactoryGithub["ciExpectation"] = (id, pr, reads) =>
    this.of(id).ciExpectation(id, pr, reads);
  prDetails: FactoryGithub["prDetails"] = (id, n) => this.of(id).prDetails(id, n);
  /** None read ahead: each is then read by itself. */
  verificationReads: FactoryGithub["verificationReads"] = async (id, numbers) =>
    (await this.of(id).verificationReads?.(id, numbers)) ?? new Map();
  emptyRollups: FactoryGithub["emptyRollups"] = async (id, shas) =>
    (await this.of(id).emptyRollups?.(id, shas)) ?? new Set();
  evidence: FactoryGithub["evidence"] = (id, pr, issue) => this.of(id).evidence(id, pr, issue);
  merge: FactoryGithub["merge"] = (id, n, opts) => this.of(id).merge(id, n, opts);
  commitChecks: FactoryGithub["commitChecks"] = (id, sha) => this.of(id).commitChecks(id, sha);
  failedChecks: FactoryGithub["failedChecks"] = (id, sha) => this.of(id).failedChecks(id, sha);
  mainHead: FactoryGithub["mainHead"] = (id) => this.of(id).mainHead(id);
  mainHeadAt: FactoryGithub["mainHeadAt"] = (id, at) => this.of(id).mainHeadAt(id, at);
  behindBy: FactoryGithub["behindBy"] = (id, n, sha) => this.of(id).behindBy(id, n, sha);
  mainSince: FactoryGithub["mainSince"] = (id, n, sha) => this.of(id).mainSince(id, n, sha);
  updateBranch: FactoryGithub["updateBranch"] = (id, n, sha) =>
    this.of(id).updateBranch(id, n, sha);
  closePr: FactoryGithub["closePr"] = (id, n, comment) => this.of(id).closePr(id, n, comment);
  revertMerge: FactoryGithub["revertMerge"] = (id, merge) => this.of(id).revertMerge(id, merge);
  revertMatches: FactoryGithub["revertMatches"] = (id, revert) =>
    this.of(id).revertMatches(id, revert);
  shareVision: FactoryGithub["shareVision"] = (id, path, text) =>
    this.of(id).shareVision(id, path, text);
  failureOutput: NonNullable<FactoryGithub["failureOutput"]> = async (id, n) =>
    (await this.of(id).failureOutput?.(id, n)) ?? null;
}
