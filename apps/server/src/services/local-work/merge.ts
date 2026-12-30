import { type GithubPr, isLocalGitProject, type Project } from "@codeden/contracts";
import { conflict, ServiceError } from "../errors";
import { askerOf, type ChangeDeps, type LocalChanges } from "./changes";
import { mainMoved } from "./git";
import type { LocalItems } from "./items";

/** A squash commit's title on GitHub ends in the pull request's number, which means nothing here. */
const NUMBER_AT_END = /\s*\(#\d+\)$/;

export interface MergeRequest {
  /** Merge only while the change is at this commit. */
  sha: string | null;
  title?: string;
  /**
   * The factory merges only what passed its checks on top of the default branch as it is now. A
   * person may merge whatever merges.
   */
  by: "factory" | "user";
}

/**
 * Merging changes into the default branch of a project without GitHub, and undoing it (§9, Local
 * projects). One at a time per project, each a single commit on top of the branch.
 */
export class LocalMerges {
  private readonly turns = new Map<string, Promise<unknown>>();

  constructor(
    private readonly deps: ChangeDeps,
    private readonly changes: LocalChanges,
    private readonly items: LocalItems,
  ) {}

  merge(project: Project, number: number, req: MergeRequest): Promise<{ sha: string }> {
    return this.inTurn(project.id, () => this.mergeNow(project, number, req));
  }

  /** Undo a merged change with a new commit; what merged since stays. */
  undo(project: Project, number: number): Promise<{ sha: string }> {
    return this.inTurn(project.id, () => this.undoNow(project, number));
  }

  private inTurn<T>(projectId: string, run: () => Promise<T>): Promise<T> {
    const next = (this.turns.get(projectId) ?? Promise.resolve()).catch(() => {}).then(run);
    this.turns.set(projectId, next);
    const done = () => {
      if (this.turns.get(projectId) === next) this.turns.delete(projectId);
    };
    next.then(done, done);
    return next;
  }

  private async mergeNow(project: Project, number: number, req: MergeRequest) {
    const { git, checks } = this.deps;
    assertLocal(project);
    const found = this.changes.get(project.id, number);
    if (found.state === "draft") throw conflict("This pull request is a draft", "pr_draft");
    if (found.state !== "open")
      throw conflict(`This pull request is ${found.state} already`, "pr_decided");
    if (req.sha && req.sha !== found.headSha) {
      throw new ServiceError(
        409,
        "github_conflict",
        "New commits were submitted since. Look again.",
      );
    }
    const now = await this.changes.look(project, found, { check: true });
    const { pr, base, tree } = now;
    if (!tree) {
      throw new ServiceError(
        409,
        "github_conflict",
        `This pull request conflicts with ${pr.baseBranch}: its agent has to bring it up to date first`,
      );
    }
    if (req.by === "factory" && now.problem)
      throw new ServiceError(502, "local_checks_failed", now.problem);
    // The branch moved since its checks passed: they run again on top of it, then it merges.
    if (req.by === "factory" && !["success", "none"].includes(pr.checks.state)) throw mainMoved();
    const title = (req.title ?? pr.title).replace(NUMBER_AT_END, "");
    const text = `${title}\n\nCodeDen-Change: ${number}\n`;
    const sha = await git.commitTree(project.path, tree, base, text);
    await git.advance(project.path, pr.baseBranch, base, sha);
    checks.forget(project.id, askerOf(number));
    this.merged(pr, sha);
    return { sha };
  }

  private merged(pr: GithubPr, sha: string): void {
    const { projectId, number } = pr;
    const now = new Date().toISOString();
    const body = this.deps.store.change(projectId, number)?.body ?? "";
    this.changes.save({ projectId, number, body, mergeSha: sha, undoneSha: null, updatedAt: now });
    this.changes.record({ ...pr, state: "merged", mergedAt: now, closedAt: now, updatedAt: now });
    for (const issue of pr.linkedIssues) {
      this.items.setState(projectId, issue, { state: "closed", reason: "completed" });
    }
  }

  private async undoNow(project: Project, number: number) {
    const { git, store } = this.deps;
    assertLocal(project);
    const pr = this.changes.get(project.id, number);
    const change = store.change(project.id, number);
    if (!change?.mergeSha) throw conflict("Only a merged pull request can be undone", "not_merged");
    if (change.undoneSha) throw conflict("This pull request was undone already", "undone");
    const base = await git.branch(project.path, pr.baseBranch);
    const { mergeSha } = change;
    // As if someone had gone back to before it right after it merged: that, merged into the branch.
    const before = await git.tree(project.path, `${mergeSha}^`);
    const back = await git.commitTree(project.path, before, mergeSha, `Undo of #${number}`);
    const undone = await git.mergeTree(project.path, base, back);
    if ("conflicts" in undone) {
      throw conflict(
        `Later changes build on this one, in ${undone.conflicts.slice(0, 5).join(", ")}, so it can't be undone by itself. File an issue that says what to take back.`,
        "undo_conflicts",
      );
    }
    if (undone.tree === (await git.tree(project.path, base))) {
      throw conflict("Nothing of this pull request is left to undo", "undone");
    }
    const text = `Undo "${pr.title}"\n\nThis undoes commit ${mergeSha}.\n\nCodeDen-Change: ${number}\n`;
    const sha = await git.commitTree(project.path, undone.tree, base, text);
    await git.advance(project.path, pr.baseBranch, base, sha);
    this.changes.save({ ...change, undoneSha: sha, updatedAt: new Date().toISOString() });
    this.items.comment(project.id, number, `Undone in \`${sha.slice(0, 7)}\`.`, "codeden");
    return { sha };
  }
}

function assertLocal(project: Project): void {
  if (isLocalGitProject(project)) return;
  throw conflict(`${project.name} doesn't keep its changes on this computer`, "not_local");
}
