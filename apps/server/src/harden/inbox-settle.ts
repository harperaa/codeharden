import type {
  GithubIssue,
  GithubPr,
  InboxItem,
  InboxItemKind,
  RawEventEnvelope,
  Session,
  Settings,
} from "@codeden/contracts";
import type { EventStore } from "../events/store";
import type { AppServices } from "../services/container";
import { errorMessage } from "../services/errors";
import type { InboxService } from "../services/inbox-service";
import type { SessionRepo } from "../services/sessions/repo";
import { cleanupDue, cleanupInboxId } from "../services/sessions/worktree-cleanup";

/**
 * Inbox items that have nothing left to ask resolve by themselves
 * (`docs/harden/UPSTREAM-DEVIATIONS.md`):
 *
 * - a factory's daily digest, once a newer one of the same project arrived;
 * - a worktree that couldn't be removed, once it is gone or its cleanup isn't due any more;
 * - a pull request or issue notice (`MOOT_KINDS`), once that pull request merged or closed, or
 *   the issue closed.
 *
 * One pass runs at start, which also settles what piled up before, and one shortly after a
 * change that can settle something. It reads only what the app already knows (the synced GitHub
 * rows, the session records): no request, no file. Beside upstream's own settlers, which it
 * leaves alone: failed runs (`services/inbox-settle.ts`), triage decisions and the factory's items.
 */

export interface InboxSettlerDeps {
  store: Pick<EventStore, "subscribe">;
  inbox: Pick<InboxService, "list" | "close" | "settle">;
  repo: Pick<SessionRepo, "find">;
  github: {
    pr(projectId: string, number: number): Pick<GithubPr, "state"> | undefined;
    issue(projectId: string, number: number): Pick<GithubIssue, "state"> | undefined;
  };
  worktrees: () => Settings["worktrees"];
  now?: () => Date;
  /** How long after a change the pass runs, so a burst of events runs it once (default 1 s). */
  debounceMs?: number;
  log?: (message: string) => void;
}

const DIGEST = /^inbox:factory-digest:(.+):(\d{4}-\d{2}-\d{2})$/;

/**
 * Kinds that only point at a pull request or an issue. Not the others: an approval or a question
 * is a live session's, a failed run and a triage decision have settlers of their own, a factory
 * message can be about a merge that already happened, and a spec is the factory's to close.
 */
const MOOT_KINDS: ReadonlySet<InboxItemKind> = new Set([
  "pr_review",
  "automation_result",
  "conflict",
]);

/** Events after which an open item may have nothing left to ask. */
const RELEVANT = new Set([
  "inbox.created",
  "session.updated",
  "github.synced",
  "issue.updated",
  "pr.updated",
  "pr.merged",
  "pr.closed",
]);

/** The newest digest day of each project among these items. */
function newestDigests(items: readonly InboxItem[]): Map<string, string> {
  const newest = new Map<string, string>();
  for (const { id } of items) {
    const [, project, day] = DIGEST.exec(id) ?? [];
    if (project && day && day > (newest.get(project) ?? "")) newest.set(project, day);
  }
  return newest;
}

/** Why a worktree cleanup item has nothing left to say, or null. */
export function cleanupSettled(
  session: Session | undefined,
  now: Date,
  worktrees: Settings["worktrees"],
): string | null {
  // A kept container has the same kind of item: it is resolved when the container is removed.
  if (!session || (session.workspace?.backend && session.workspace.backend !== "local"))
    return null;
  if (session.worktreeRemovedAt) return "The worktree is gone";
  if (!session.worktreePath || session.archivedAt) return null;
  return cleanupDue(session, now, worktrees)
    ? null
    : "The session is in use again, so its worktree stays for now";
}

export class HardenInboxSettler {
  private unsubscribe: (() => void) | undefined;
  private timer: NodeJS.Timeout | undefined;
  private stopped = false;

  constructor(private readonly deps: InboxSettlerDeps) {}

  start(): void {
    this.stopped = false;
    this.unsubscribe = this.deps.store.subscribe((events) => this.onEvents(events));
    this.soon(0);
  }

  stop(): void {
    this.stopped = true;
    this.unsubscribe?.();
    clearTimeout(this.timer);
    this.timer = undefined;
  }

  /** Settle every open item that has nothing left to ask; returns them. */
  sweep(): InboxItem[] {
    const open = this.deps.inbox.list();
    const digests = newestDigests(open);
    const settled: InboxItem[] = [];
    for (const item of open) {
      const note = this.reason(item, digests);
      if (!note) continue;
      const by = { by: "codeden" as const, note };
      settled.push(
        // A start conflict that is resolved reads as decided; nobody decided this one.
        item.kind === "conflict"
          ? this.deps.inbox.close(item, "dismissed", by)
          : this.deps.inbox.settle(item, by),
      );
    }
    if (settled.length > 0) {
      this.deps.log?.(`inbox: ${settled.length} item(s) had nothing left to ask`);
    }
    return settled;
  }

  private reason(item: InboxItem, digests: ReadonlyMap<string, string>): string | null {
    const [, project, day] = DIGEST.exec(item.id) ?? [];
    if (project && day) {
      const newest = digests.get(project) ?? day;
      return newest > day ? `A newer digest arrived (${newest})` : null;
    }
    if (item.kind === "cleanup_failed") {
      if (!item.sessionId || item.id !== cleanupInboxId(item.sessionId)) return null;
      const session = this.deps.repo.find(item.sessionId)?.session;
      return cleanupSettled(session, this.deps.now?.() ?? new Date(), this.deps.worktrees());
    }
    if (!MOOT_KINDS.has(item.kind) || !item.projectId) return null;
    const { pr, issue } = item;
    if (pr) {
      const state = this.deps.github.pr(item.projectId, pr.number)?.state ?? pr.state;
      return state === "merged" || state === "closed" ? `PR #${pr.number} ${state}` : null;
    }
    if (issue && this.deps.github.issue(item.projectId, issue.number)?.state === "closed") {
      return `Issue #${issue.number} was closed`;
    }
    return null;
  }

  private onEvents(events: RawEventEnvelope[]): void {
    if (events.some((e) => RELEVANT.has(e.type))) this.soon(this.deps.debounceMs ?? 1000);
  }

  private soon(ms: number): void {
    if (this.stopped || this.timer) return;
    this.timer = setTimeout(() => {
      this.timer = undefined;
      if (this.stopped) return;
      try {
        this.sweep();
      } catch (error) {
        this.deps.log?.(`inbox: settling items: ${errorMessage(error)}`);
      }
    }, ms);
    this.timer.unref?.();
  }
}

const settlers = new WeakMap<AppServices, HardenInboxSettler>();

/** Started and stopped with the Dashboard's routes, like verification: no upstream call site. */
export function startHardenInboxSettler(s: AppServices): void {
  if (settlers.has(s)) return;
  const settler = new HardenInboxSettler({
    store: s.store,
    inbox: s.inbox,
    repo: s.sessionRepo,
    github: s.github.data,
    worktrees: () => s.settings.get().worktrees,
    log: (message) => console.warn(`[codeharden] ${message}`),
  });
  settlers.set(s, settler);
  settler.start();
}

export function stopHardenInboxSettler(s: AppServices): void {
  settlers.get(s)?.stop();
  settlers.delete(s);
}
