import {
  type GithubPr,
  type GithubPrDetails,
  type GithubPrDiff,
  githubPrId,
  isLocalWorkUrl,
  LOCAL_WORK_AUTHOR,
  type LocalChange,
  type LocalCheckResult,
  localWorkUrl,
  type Project,
  type Session,
} from "@codeden/contracts";
import type { EventStore } from "../../events/store";
import { hardenChangeKey, hardenLastRun, hardenWithChecked } from "../../harden/local-work";
import { badRequest, conflict, notFound } from "../errors";
import { diffPr } from "../github/diff";
import { withoutPatch } from "../github/pr-files";
import type { CreatePullRequestInput, CreatePullRequestResult } from "../github/pull-requests";
import { EMPTY_CHECKS } from "../github/rows";
import type { GithubStore } from "../github/store";
import { type RunnerDeps, runnerForSession, toServiceError } from "../runner-port";
import type { SessionRepo } from "../sessions/repo";
import { sessionWorkdir } from "../sessions/workdir";
import { type Command, type LocalChecks, summaryOf } from "./checks";
import type { ChangedFile, LocalGit } from "./git";
import type { LocalWorkStore } from "./store";

export interface ChangeDeps extends RunnerDeps {
  rows: GithubStore;
  store: LocalWorkStore;
  events: EventStore;
  repo: SessionRepo;
  git: LocalGit;
  checks: LocalChecks;
}

/** A change as it would merge now, on top of the default branch. */
export interface ChangeNow {
  pr: GithubPr;
  base: string;
  head: string;
  /** What the default branch would hold after the merge; null while they conflict. */
  tree: string | null;
  /** What its checks came to, for their output; empty while they haven't finished. */
  results: LocalCheckResult[];
  /** Why the default branch's list of checks can't be used; the factory waits then. */
  problem: string | null;
}

export const defaultBranchOf = (project: Project): string => project.defaultBranch ?? "main";

const isOpen = (pr: GithubPr) => pr.state === "open" || pr.state === "draft";

/** `Fixes #4`, as GitHub reads it. */
const CLOSES = /\b(?:fix(?:e[sd])?|close[sd]?|resolve[sd]?)\s+#(\d+)\b/gi;

/**
 * The changes of a project without GitHub (§9, Local projects): what a pull request is there. A
 * change is a branch of the project's own repository at the commit its agent submitted, so nothing
 * is pushed anywhere. Its checks run on it merged into the default branch as that is now.
 */
export class LocalChanges {
  /** What two commits differ in never changes. */
  private readonly diffs = new Map<string, Promise<ChangedFile[]>>();

  constructor(private readonly deps: ChangeDeps) {}

  get(projectId: string, number: number): GithubPr {
    const pr = this.deps.rows.pr(projectId, number);
    if (!pr || !isLocalWorkUrl(pr.url)) {
      throw notFound(`There is no pull request #${number}`, "pr_not_found");
    }
    return pr;
  }

  /**
   * `create_pull_request` in a local project: submit the session's branch as a change, or its new
   * commits to the change it has open.
   */
  async submit(
    project: Project,
    session: Session,
    input: CreatePullRequestInput,
  ): Promise<CreatePullRequestResult> {
    const { rows, repo, git } = this.deps;
    const { branch } = session;
    if (!branch) throw conflict("This session has no branch to submit", "no_branch");
    const base = defaultBranchOf(project);
    if (branch === base) {
      throw conflict(
        `The session works on ${base} itself; a pull request needs its own branch`,
        "same_branch",
      );
    }
    const commit = await this.commitLeft(session, input.commitMessage);
    const head = await git.branch(project.path, branch);
    const existing = rows.prs(project.id, "open").find((p) => p.headBranch === branch);
    const from = await this.baseOf(project, base, head);
    if ((await git.commitsSince(project.path, from, head)) === 0) {
      throw conflict(
        `There is nothing in this pull request yet: ${branch} has no commits of its own`,
        "no_commits",
      );
    }
    const commits = await git.log(project.path, from, head);
    const tip = await git.branch(project.path, base);
    const commands = await this.deps.checks.commandsAt(project, tip);
    const issue = input.issue ?? session.issue?.number ?? null;
    // Nothing is awaited between taking a number and recording the change under it.
    const number = existing?.number ?? this.deps.store.nextNumber(project.id);
    const before = this.deps.store.change(project.id, number);
    const body = input.body ?? before?.body ?? "";
    const now = new Date().toISOString();
    const url = localWorkUrl(project.id, number);
    const { hardenChecked } = before ?? {};
    const saved = { projectId: project.id, number, body, hardenChecked, updatedAt: now };
    this.save({ ...saved, mergeSha: null, undoneSha: null });
    const submitted = this.record({
      id: githubPrId(project.id, number),
      projectId: project.id,
      number,
      title: input.title,
      state: input.draft && !existing ? "draft" : (existing?.state ?? "open"),
      url,
      author: LOCAL_WORK_AUTHOR,
      headBranch: branch,
      baseBranch: base,
      headSha: head,
      checks: this.deps.checks.expected(commands),
      reviewDecision: "none",
      reviews: [],
      mergeable: "unknown",
      linkedIssues: linkedIssues(
        project.id,
        rows,
        body,
        issue ?? existing?.linkedIssues[0] ?? null,
      ),
      requestedReviewers: [],
      commits,
      sessionId: session.id,
      createdAt: existing?.createdAt ?? now,
      updatedAt: now,
      mergedAt: null,
      closedAt: null,
    });
    // The branch may go with its worktree; the change stays.
    await git.keep(project.path, `changes/${number}`, head);
    const pr = (await this.look(project, submitted, { check: true })).pr;
    repo.update(session.id, (s) => ({
      ...s,
      pr: { number, url, state: pr.state, title: pr.title },
      issue: s.issue ?? (issue ? { number: issue, url: localWorkUrl(project.id, issue) } : null),
    }));
    return { number, url, state: pr.state, created: !existing, branch, base, commit };
  }

  /** Commit what the agent left uncommitted, when it gave a message for it. */
  private async commitLeft(session: Session, message?: string): Promise<string | null> {
    const runner = runnerForSession(this.deps, session.id);
    const cwd = sessionWorkdir(session);
    try {
      const { files } = await runner.request({ name: "git.status", cwd }, 30_000);
      if (files.length === 0) return null;
      if (!message) {
        throw badRequest(
          `There are ${files.length} uncommitted change(s). Commit them first or pass commitMessage.`,
          "uncommitted_changes",
        );
      }
      return (await runner.request({ name: "git.commit", cwd, message }, 5 * 60_000)).commit;
    } catch (error) {
      throw toServiceError(error);
    }
  }

  /**
   * A change as it stands against the default branch now: whether it merges, and its checks there.
   * What is new about it is recorded. With `check`, files nobody checked yet are.
   */
  async look(project: Project, pr: GithubPr, opts: { check?: boolean } = {}): Promise<ChangeNow> {
    const { git, checks } = this.deps;
    const head = pr.headSha ?? "";
    const base = await git.branch(project.path, pr.baseBranch);
    if (!isOpen(pr)) return { pr, base, head, tree: null, results: [], problem: null };
    const merged = await git.mergeTree(project.path, base, head);
    const tree = "tree" in merged ? merged.tree : null;
    const { commands, problem } = await checks.listAt(project, base);
    if (tree && opts.check) {
      const commit = () =>
        git.commitTree(project.path, tree, base, `Check of #${pr.number} on ${pr.baseBranch}`);
      checks.request(project, { asker: askerOf(pr.number), tree, commands, commit });
    }
    const checked = this.checked(project, pr.number, head, tree, commands);
    const next: GithubPr = {
      ...pr,
      mergeable: tree ? "mergeable" : "conflicting",
      checks: checked.checks,
    };
    return { pr: this.record(next), base, head, tree, results: checked.results, problem };
  }

  /**
   * How the checks of a change at `head` stand. Where nothing would run (the default branch has no
   * checks, or they conflict), the last run at that head still counts when it failed.
   */
  private checked(
    project: Project,
    number: number,
    head: string,
    tree: string | null,
    commands: Command[],
  ): { checks: GithubPr["checks"]; results: LocalCheckResult[] } {
    const { rows, store, checks } = this.deps;
    const change = store.change(project.id, number);
    const runOf = (of: string) => store.checkRun(project.id, of);
    if (tree && commands.length > 0) {
      const next = hardenWithChecked(change, head, tree, runOf);
      // Not for a head that new commits replaced meanwhile.
      if (next && rows.pr(project.id, number)?.headSha === head) this.save(next);
      const results = checks.finished(project.id, tree, commands)?.results ?? [];
      return { checks: checks.state(project, tree, commands), results };
    }
    const last = hardenLastRun(change, head, runOf);
    if (last?.state !== "failure") return { checks: EMPTY_CHECKS, results: [] };
    return { checks: summaryOf(last), results: last.results };
  }

  /** Append what differs from the stored row, as the sync does for GitHub's. */
  record(next: GithubPr): GithubPr {
    const prev = this.deps.rows.pr(next.projectId, next.number);
    // Decided meanwhile: what was read before that is no news.
    if (prev && !isOpen(prev) && isOpen(next)) return prev;
    const events = diffPr(prev, next, { viewer: LOCAL_WORK_AUTHOR });
    if (events.length > 0) this.deps.events.append(events);
    return next;
  }

  save(change: LocalChange): void {
    this.deps.events.append([{ type: "local.change.saved", sessionId: null, payload: { change } }]);
  }

  async details(project: Project, number: number): Promise<GithubPrDetails> {
    return (await this.read(project, number)).details;
  }

  /** Everything about a change, from one look at it. */
  async read(project: Project, number: number) {
    const found = this.get(project.id, number);
    const { pr, tree, results, problem } = await this.look(project, found, { check: true });
    const files = await this.files(project, pr);
    const change = this.deps.store.change(project.id, number);
    const failed = results.filter((r) => !r.passed);
    const details: GithubPrDetails = {
      ...pr,
      body: change?.body ?? "",
      local: {
        undoneSha: change?.undoneSha ?? null,
        failures: failed.map(({ command, output }) => ({ command, output })),
      },
      additions: files.reduce((n, f) => n + f.additions, 0),
      deletions: files.reduce((n, f) => n + f.deletions, 0),
      changedFiles: files.length,
      mergeState:
        pr.state === "draft" ? "draft" : pr.mergeable === "conflicting" ? "dirty" : "clean",
      files: files.map(({ entry: _entry, ...f }) => withoutPatch(f)),
    };
    // What the change itself changes, by git's own ids of it.
    return { pr, tree, details, problem, diffKey: hardenChangeKey(files) };
  }

  async diff(project: Project, number: number): Promise<GithubPrDiff> {
    const pr = this.get(project.id, number);
    const files = (await this.files(project, pr)).map(({ entry: _entry, ...f }) => f);
    return { headSha: pr.headSha, changedFiles: files.length, files };
  }

  /** The files of a change against where it left the default branch, or of its merge. */
  private async files(project: Project, pr: GithubPr): Promise<ChangedFile[]> {
    if (!pr.headSha) return [];
    const mergeSha = this.deps.store.change(project.id, pr.number)?.mergeSha;
    const [base, head] = mergeSha
      ? [`${mergeSha}^`, mergeSha]
      : [await this.baseOf(project, pr.baseBranch, pr.headSha), pr.headSha];
    const key = `${project.id}:${base}:${head}`;
    let read = this.diffs.get(key);
    if (!read) {
      read = this.deps.git.diff(project.path, base, head);
      this.diffs.set(key, read);
      read.catch(() => this.diffs.delete(key));
      if (this.diffs.size > 32) this.diffs.delete(this.diffs.keys().next().value ?? key);
    }
    return read;
  }

  private async baseOf(project: Project, branch: string, head: string): Promise<string> {
    const { git } = this.deps;
    const tip = await git.branch(project.path, branch);
    const base = await git.mergeBase(project.path, tip, head);
    if (base) return base;
    throw conflict(`This branch shares no history with ${branch}`, "unrelated_histories");
  }

  close(project: Project, number: number): GithubPr {
    const pr = this.get(project.id, number);
    if (!isOpen(pr)) return pr;
    this.deps.checks.forget(project.id, askerOf(number));
    const now = new Date().toISOString();
    // Checks that hadn't finished won't.
    const checks = pr.checks.state === "pending" ? EMPTY_CHECKS : pr.checks;
    return this.record({ ...pr, checks, state: "closed", closedAt: now, updatedAt: now });
  }

  /** Look again at the open changes, after a check finished. */
  async refreshOpen(project: Project): Promise<void> {
    const open = this.deps.rows.prs(project.id, "open").filter((p) => isLocalWorkUrl(p.url));
    for (const pr of open) await this.look(project, pr);
  }
}

/** Who a check run is for. */
export const askerOf = (number: number) => `change:${number}`;

/** The work items a change resolves: those its description names, and the session's own. */
function linkedIssues(
  projectId: string,
  rows: GithubStore,
  body: string,
  own: number | null,
): number[] {
  const named = [...body.matchAll(CLOSES)].map((m) => Number(m[1]));
  const all = new Set([...(own ? [own] : []), ...named]);
  return [...all].filter((n) => rows.issue(projectId, n));
}
