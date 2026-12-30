import {
  type FactoryItem,
  type GitHubIssueRef,
  type GitHubRepo,
  type GithubIssue,
  type GithubMove,
  isFactoryMode,
  isLocalWorkUrl,
  type NewEvent,
  type Project,
} from "@codeden/contracts";
import type { EventStore } from "../../events/store";
import { errorMessage, ServiceError } from "../errors";
import type { Exec } from "../exec";
import { gitLine } from "../factory/setup-git";
import type { FactoryStore } from "../factory/store";
import { diffIssue, type RestIssue, toGithubIssue } from "../github/diff";
import type { GithubService } from "../github/github-service";
import { isCodedenComment, withoutMarker } from "../github/issues";
import type { SessionRepo } from "../sessions/repo";
import { defaultBranchOf } from "./changes";
import type { LocalWork } from "./service";

/** What the connection says is missing, as one plain sentence without its full stop. */
const signIn = (message: string | null) =>
  message ? message.replaceAll("`", "").replace(/\.$/, "") : "Sign in to GitHub";

const label = (project: Project) =>
  project.kind === "local" && project.pendingGithub
    ? `${project.pendingGithub.owner}/${project.pendingGithub.repo}`
    : project.name;

const nullWhenGone = (error: unknown): null => {
  if (error instanceof ServiceError && error.status === 404) return null;
  throw error;
};

/** The comment on an issue that was moved, before its address on GitHub. */
const MOVED = "Moved to GitHub: ";

/** How long GitHub's answer about a repository's branch counts. */
const BRANCH_KNOWN_MS = 60_000;

/** Work an agent or the merge queue is on: it finishes where it started. */
const IN_PROGRESS = ["building", "verifying", "watching"] as const;

export interface LocalMoveDeps {
  work: LocalWork;
  items: FactoryStore;
  events: EventStore;
  repo: SessionRepo;
  github: GithubService;
  exec: Exec;
  globalStop: () => boolean;
  log?: (message: string) => void;
}

/**
 * From local work to GitHub (§9, Local projects). A project whose folder gets a GitHub repository
 * works through issues and pull requests from then on. What its factory has in progress finishes
 * here first, without anything new being started; then its open work items become issues there, and
 * the project becomes a GitHub project.
 *
 * Nothing is pushed for the person: a branch with commits GitHub doesn't have is theirs to push.
 */
export class LocalMove {
  /** The moves under way, by project. */
  private readonly moves = new Map<string, Promise<boolean>>();
  /** The branch each repository was said to work on, for the views that keep asking. */
  private readonly branches = new Map<string, { branch: string; until: number }>();

  constructor(private readonly deps: LocalMoveDeps) {}

  /** Whether work kept here has to move before the project is on GitHub. */
  isNeeded(projectId: string): boolean {
    const { rows } = this.deps.work;
    const isKept = (row: { url: string }) => isLocalWorkUrl(row.url);
    return rows.issues(projectId, "all").some(isKept) || rows.prs(projectId, "all").some(isKept);
  }

  /** Work that finishes here first; none once the project is no factory any more. */
  inProgress(project: Project): FactoryItem[] {
    if (!isFactoryMode(project.autonomyMode)) return [];
    return this.deps.items.items(project.id, [...IN_PROGRESS]);
  }

  /** Where the move stands; null for a project that isn't moving. */
  async status(project: Project): Promise<GithubMove | null> {
    if (project.kind !== "local" || !project.pendingGithub) return null;
    const { owner, repo } = project.pendingGithub;
    const inProgress = this.inProgress(project);
    // Merging closes these, so they don't go along.
    const finishing = new Set(inProgress.map((i) => i.issue?.number));
    return {
      repository: `${owner}/${repo}`,
      inProgress: inProgress.length,
      openItems: this.openItems(project.id).filter((i) => !finishing.has(i.number)).length,
      // GitHub not answering is nothing for the person to do: the next tick asks again.
      blockedBy: await this.blocker(project).catch(() => null),
    };
  }

  private openItems(projectId: string): GithubIssue[] {
    const { rows } = this.deps.work;
    return rows
      .issues(projectId, "open", 10_000)
      .filter((i) => isLocalWorkUrl(i.url))
      .sort((a, b) => a.number - b.number);
  }

  /** What only the person can do about it, without a full stop. */
  private async blocker(project: Project): Promise<string | null> {
    if (this.inProgress(project).length > 0) {
      return project.killSwitch || this.deps.globalStop()
        ? "The factory is stopped. Resume it so the work in progress can finish."
        : null;
    }
    const { connected, message } = await this.deps.github.connection();
    if (!connected) return signIn(message);
    const branch = defaultBranchOf(project);
    const into = await this.branchThere(project);
    if (!into) return `Check that you can open ${label(project)} on GitHub`;
    const push = `git push origin ${into === branch ? branch : `${branch}:${into}`}`;
    const git = (args: string[]) => gitLine(this.deps.exec, project.path, args);
    const there = await git(["rev-parse", "--verify", "--quiet", `refs/remotes/origin/${into}`]);
    if (!there) return `Push ${branch} to GitHub, with: ${push}`;
    const ahead = Number(await git(["rev-list", "--count", `${there}..refs/heads/${branch}`]));
    if (ahead === 0) return null;
    return `GitHub doesn't have the last ${ahead === 1 ? "commit" : `${ahead} commits`} on ${branch} yet. Push them, with: ${push}`;
  }

  /**
   * Finish the move when nothing is in the way. True once the project is on GitHub. Asked again
   * meanwhile, it is the same move: an issue is never created twice. One that was cut off goes on
   * where it stopped: what has an issue there is closed here first.
   */
  finish(project: Project): Promise<boolean> {
    const underWay = this.moves.get(project.id);
    if (underWay) return underWay;
    const move = this.finishNow(project).finally(() => this.moves.delete(project.id));
    this.moves.set(project.id, move);
    return move;
  }

  /**
   * The branch pull requests go into there: GitHub's default one, or in a repository that is still
   * empty the one pushed first, the project's own. Null when GitHub doesn't show the repository.
   * GitHub itself is asked, never the project's git: its config can name programs to run.
   */
  private async branchThere(project: Project): Promise<string | null> {
    if (project.kind !== "local" || !project.pendingGithub) return null;
    const { owner, repo } = project.pendingGithub;
    const known = this.branches.get(label(project));
    if (known && known.until > Date.now()) return known.branch;
    const { client } = this.deps.github;
    const found = await client
      .run(async (o) => (await o.rest.repos.get({ owner, repo })).data)
      .catch(nullWhenGone);
    if (!found) return null;
    const named = found.default_branch;
    const there = await client
      .run((o) => o.rest.repos.getBranch({ owner, repo, branch: named }))
      .catch(nullWhenGone);
    const branch = there ? named : defaultBranchOf(project);
    this.branches.set(label(project), { branch, until: Date.now() + BRANCH_KNOWN_MS });
    return branch;
  }

  private async finishNow(project: Project): Promise<boolean> {
    if (project.kind !== "local" || !project.pendingGithub) return false;
    if (this.inProgress(project).length > 0 || (await this.blocker(project))) return false;
    const into = await this.branchThere(project);
    if (!into) return false;
    const at = { ...project.pendingGithub, defaultBranch: into };
    const moved = this.movedBefore(project.id);
    const created: GithubIssue[] = [];
    for (const issue of this.openItems(project.id)) {
      const now = await this.createThere(at, issue, moved);
      const there = { number: now.number, url: now.url, title: now.title };
      created.push(now);
      moved.set(issue.number, there);
      this.follow(project.id, issue.number, there);
      const { items } = this.deps.work;
      items.comment(project.id, issue.number, `${MOVED}${there.url}`, "codeden");
      items.setState(project.id, issue.number, { state: "closed" });
    }
    await this.deps.work.checks.dispose(project).catch((error: unknown) => {
      this.deps.log?.(`local work: ${project.name}: ${errorMessage(error)}`);
    });
    // As it is by now: GitHub took a while, and the person may have changed something.
    const current = this.deps.work.projectOf(project.id);
    if (current?.kind !== "local") return false;
    this.letGo(project.id, moved);
    const { pendingGithub: _done, ...rest } = current;
    const updatedAt = new Date().toISOString();
    const next: Project = { ...rest, kind: "github", github: at, updatedAt };
    const asked = this.requests(project.id, moved);
    this.deps.events.append([
      { type: "project.updated", sessionId: null, payload: { project: next } },
      // After it: becoming a GitHub project forgets the old numbers and what they were filed for.
      ...asked,
      // GitHub's own list can lag behind what was just created there.
      ...created.flatMap((issue) => diffIssue(undefined, issue)),
    ]);
    this.deps.github.sync.soon(project.id, { now: true });
    this.deps.log?.(`projects: ${project.name}: moved to ${at.owner}/${at.repo}`);
    return true;
  }

  /** What an earlier try that was cut off had moved already. */
  private movedBefore(projectId: string): Map<number, GitHubIssueRef> {
    const { rows, store } = this.deps.work;
    const moved = new Map<number, GitHubIssueRef>();
    for (const { number, title, url } of rows.issues(projectId, "closed", 10_000)) {
      if (!isLocalWorkUrl(url)) continue;
      const said = store.comments(projectId, number).find((c) => c.body.startsWith(MOVED));
      const there = said && withoutMarker(said.body).slice(MOVED.length).trim();
      const at = there && /\/issues\/(\d+)$/.exec(there);
      if (there && at) moved.set(number, { number: Number(at[1]), url: there, title });
    }
    return moved;
  }

  /** What the person's requests were filed as, under the numbers their issues have there. */
  private requests(projectId: string, moved: ReadonlyMap<number, GitHubIssueRef>): NewEvent[] {
    return [...moved].flatMap(([from, to]) => {
      const askedFor = this.deps.work.store.askedFor(projectId, from);
      if (!askedFor) return [];
      const request = { projectId, issueNumber: to.number, askedFor };
      return [{ type: "factory.request.recorded", sessionId: null, payload: { request } }];
    });
  }

  /** Straight to GitHub: the stored rows are still those of the work kept here. */
  private async createThere(
    { owner, repo }: GitHubRepo,
    issue: GithubIssue,
    moved: ReadonlyMap<number, GitHubIssueRef>,
  ): Promise<GithubIssue> {
    const said = this.deps.work.store
      .comments(issue.projectId, issue.number)
      .filter((c) => !isCodedenComment(c.body))
      .map((c) => `> ${c.body.split("\n").join("\n> ")}`);
    const body = [this.renumbered(issue, moved), ...said].join("\n\n");
    const { data } = await this.deps.github.client.run((o) =>
      o.rest.issues.create({ owner, repo, title: issue.title, body, labels: issue.labels }),
    );
    return toGithubIssue(issue.projectId, data as RestIssue);
  }

  /** `#4` in a description is another issue on GitHub, unless that one moved too. */
  private renumbered(issue: GithubIssue, moved: ReadonlyMap<number, GitHubIssueRef>): string {
    const { rows } = this.deps.work;
    return (issue.body ?? "").replace(/(^|[\s(])#(\d+)\b/gm, (all, before: string, n: string) => {
      const number = Number(n);
      const there = moved.get(number);
      if (there) return `${before}#${there.number}`;
      const isKept = rows.issue(issue.projectId, number) || rows.pr(issue.projectId, number);
      return isKept ? `${before}item ${number}` : all;
    });
  }

  /** The factory's item and the sessions of a work item go on under its issue. */
  private follow(projectId: string, number: number, there: GitHubIssueRef): void {
    const { items, repo } = this.deps;
    for (const item of items.items(projectId)) {
      if (item.issue?.number !== number || !isLocalWorkUrl(item.issue.url)) continue;
      items.updateItem(item.id, (i) => ({ ...i, issue: there, workKey: `issue:${there.number}` }));
    }
    for (const session of repo.list({ projectId })) {
      if (session.issue?.number !== number || !isLocalWorkUrl(session.issue.url)) continue;
      repo.update(session.id, (s) => ({ ...s, issue: there }));
    }
  }

  /** Numbers of finished work mean other issues on GitHub: its history stays, without them. */
  private letGo(projectId: string, moved: ReadonlyMap<number, GitHubIssueRef>): void {
    const { items, repo } = this.deps;
    const all = items.items(projectId);
    const kept = <T extends { url: string }>(ref: T | null) =>
      ref && isLocalWorkUrl(ref.url) ? null : ref;
    const changes = all.map((item) => {
      const issue = kept(item.issue);
      const pr = kept(item.pr);
      const isUnderWay = (IN_PROGRESS as readonly string[]).includes(item.stage);
      return {
        item,
        next: {
          ...item,
          issue,
          pr,
          rebuiltFrom: kept(item.rebuiltFrom),
          // What it waited for is an issue there now, or was finished here.
          ...(item.dependsOn
            ? { dependsOn: item.dependsOn.flatMap((n) => moved.get(n)?.number ?? []) }
            : {}),
          ...(item.issue && !issue ? { workKey: `local:${item.issue.number}` } : {}),
          // Left behind by a factory that was switched off: it starts over there.
          ...(isUnderWay
            ? { stage: "backlog" as const, builderSessionId: null, reviewerSessionId: null }
            : {}),
        },
      };
    });
    for (const { item, next } of changes) {
      if (JSON.stringify(next) !== JSON.stringify(item)) items.updateItem(item.id, () => next);
    }
    // All at once: a number on GitHub can be one that was another item's here.
    const loop = items.loop(projectId);
    if (loop && loop.holds.length > 0) {
      const holds = loop.holds.flatMap((h) => {
        const there = moved.get(h.issueNumber);
        return there ? [{ ...h, issueNumber: there.number }] : [];
      });
      items.saveLoop({ ...loop, holds });
    }
    for (const session of repo.list({ projectId })) {
      const issue = kept(session.issue);
      const pr = kept(session.pr);
      if (issue !== session.issue || pr !== session.pr) {
        repo.update(session.id, (s) => ({ ...s, issue, pr }));
      }
    }
  }
}
