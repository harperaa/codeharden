import {
  HARDEN_REF_NOTICE_TITLE,
  type HardenRefChange,
  type InboxItem,
  type Project,
  type Session,
} from "@codeden/contracts";
import { errorMessage, ServiceError } from "../../../services/errors";

/**
 * The refs of a repository around a sandbox's push window (final review, I-A). While the token's
 * rule is live at the provider's proxy, the placeholder works for any `git-receive-pack` of the
 * repository, and the ref updates are in the request's body, which no rule can see: an agent that
 * read the placeholder from the push's git process could update any branch or tag GitHub doesn't
 * protect. So the server reads the repository's branches and tags itself, with its own GitHub
 * access (never through the sandbox), just before the rule is laid and again once it is removed;
 * any ref other than the session's own branch (and the own branches of other pushes of this
 * server in flight at the same time) that appeared, moved or disappeared in between is reported to
 * the person at once (`RefNotices`), and the session is held until they look.
 *
 * Someone else pushing to the repository in that window (the person, CI, a bot) shows up too: the
 * notice says so. What it can't see is a change undone within the window.
 */

/** Every branch and tag of a repository, as GitHub reports them now. */
export interface RefsApi {
  /** Full ref name (`refs/heads/…`, `refs/tags/…`) → the object id it points at. */
  refs(owner: string, repo: string): Promise<Map<string, string>>;
}

/** The changes between two readings, leaving out `excused` branches (short names). */
export function refChanges(
  before: Map<string, string>,
  after: Map<string, string>,
  excused: ReadonlySet<string>,
): HardenRefChange[] {
  const names = [...new Set([...before.keys(), ...after.keys()])].sort();
  return names.flatMap((ref) => {
    if (ref.startsWith("refs/heads/") && excused.has(ref.slice("refs/heads/".length))) return [];
    const was = before.get(ref) ?? null;
    const now = after.get(ref) ?? null;
    return was === now ? [] : [{ ref, before: was, after: now }];
  });
}

/** What the notices need of the inbox (`InboxService`). */
export interface NoticeInbox {
  put(item: InboxItem): InboxItem;
  list(query: { sessionId?: string }): InboxItem[];
}

const NOTICE_KEY = "harden-ref-notice";

const short = (sha: string | null) => (sha ? sha.slice(0, 12) : "none");

function describe(change: HardenRefChange): string {
  if (change.before === null) return `${change.ref} created at ${short(change.after)}`;
  if (change.after === null) return `${change.ref} deleted (was ${short(change.before)})`;
  return `${change.ref} moved from ${short(change.before)} to ${short(change.after)}`;
}

/**
 * Security notices about refs that changed during a push window: an inbox item (high priority,
 * "needs you") and a warning in the session's timeline. The session is held while its notice is
 * open: no new message or answer starts a turn there (`held`), on any device, until the person
 * resolves or dismisses the item. The hold lives in the inbox, so a restart keeps it.
 */
export class RefNotices {
  constructor(
    private readonly deps: {
      inbox: NoticeInbox;
      /** A warning in the session's timeline. */
      note(sessionId: string, message: string): void;
      now: () => number;
      log?: (message: string) => void;
    },
  ) {}

  /**
   * Report changed refs, or `null` when the refs couldn't be read after the window (then what
   * happened in it isn't known, which is reported the same way).
   */
  raise(
    session: Session,
    project: Project,
    repo: string,
    changes: HardenRefChange[] | null,
    detail?: string,
  ): InboxItem {
    const at = new Date(this.deps.now()).toISOString();
    const what =
      changes === null
        ? `The refs of ${repo} couldn't be read again after this session's push from its sandbox${detail ? ` (${detail})` : ""}, so whether anything else changed while the GitHub token was live at the provider's proxy isn't known.`
        : `While the GitHub token was live at the provider's proxy for this session's push from its sandbox, these refs of ${repo} changed, and only the session's own branch should have: ${changes.map(describe).join("; ")}.`;
    const body = [
      what,
      "If you or someone else pushed them in that minute, dismiss this. Otherwise check them on GitHub now: an agent in the sandbox could have used the token for them. Rulesets on every branch and tag stop this (Settings › Sandboxes, the project's protection).",
      "This session is held: no new message or answer starts a turn in it until this item is resolved or dismissed.",
    ].join("\n\n");
    const item: InboxItem = {
      id: `inbox:${session.id}:${NOTICE_KEY}:${this.deps.now()}`,
      kind: "message",
      status: "open",
      priority: "high",
      notify: "needs_you",
      title: HARDEN_REF_NOTICE_TITLE,
      body,
      projectId: project.id,
      sessionId: session.id,
      threadId: session.rootThreadId,
      itemId: null,
      requestId: null,
      issue: session.issue,
      pr: session.pr,
      automationRunId: session.automationRunId,
      createdAt: at,
      updatedAt: at,
      resolvedAt: null,
      resolution: null,
    };
    this.deps.inbox.put(item);
    this.deps.note(
      session.id,
      `${HARDEN_REF_NOTICE_TITLE}. ${what} The session is held until you look (Inbox).`,
    );
    this.deps.log?.(
      `sandboxes: security notice for session ${session.id}: ${changes === null ? "refs unreadable after a push" : changes.map((c) => c.ref).join(", ")}`,
    );
    return item;
  }

  /** Why the session is held now (an open notice), or null. */
  held(sessionId: string): string | null {
    let open: InboxItem | undefined;
    try {
      open = this.deps.inbox
        .list({ sessionId })
        .find((i) => i.status === "open" && i.id.startsWith(`inbox:${sessionId}:${NOTICE_KEY}:`));
    } catch {
      return null;
    }
    return open
      ? "This session is held by a security notice about refs that changed during its sandbox's push: resolve or dismiss it in the Inbox first"
      : null;
  }

  /** `held`, thrown as the 409 a person sees. */
  assertNotHeld(sessionId: string): void {
    const why = this.held(sessionId);
    if (why) throw new ServiceError(409, "security_hold", why);
  }
}

/** One push window's watch: its reading before, and what is excused. */
interface OpenWindow {
  key: string;
  before: Map<string, string>;
  excused: Set<string>;
}

/** Reads a repository's refs around each push window and reports what else changed. */
export class RefWatch {
  private readonly open = new Set<OpenWindow>();

  constructor(
    private readonly deps: {
      api: () => RefsApi | null;
      notices: RefNotices;
      log?: (message: string) => void;
    },
  ) {}

  /**
   * Read the refs before a push of `branch`. Throws 503 when they can't be read: a window whose
   * misuse couldn't be seen isn't opened.
   */
  async before(
    repo: { owner: string; repo: string },
    branch: string,
  ): Promise<{ close(session: Session, project: Project): Promise<void> }> {
    const api = this.deps.api();
    const name = `${repo.owner}/${repo.repo}`;
    let before: Map<string, string>;
    try {
      if (!api) throw new Error("GitHub isn't connected on this server");
      before = await api.refs(repo.owner, repo.repo);
    } catch (error) {
      throw new ServiceError(
        503,
        "sandbox_push_refused",
        `${name}'s branches and tags couldn't be read before the push, so it wasn't made (the app checks them around every push from a sandbox): ${errorMessage(error)}`,
      );
    }
    const key = name.toLowerCase();
    const window: OpenWindow = { key, before, excused: new Set([branch]) };
    // Pushes of this server in flight at the same time excuse each other's own branches.
    for (const other of this.open) {
      if (other.key !== key) continue;
      other.excused.add(branch);
      for (const b of other.excused) window.excused.add(b);
    }
    this.open.add(window);
    return {
      close: async (session, project) => {
        this.open.delete(window);
        let after: Map<string, string>;
        try {
          after = await api.refs(repo.owner, repo.repo);
        } catch (error) {
          this.deps.notices.raise(session, project, name, null, errorMessage(error));
          return;
        }
        const changes = refChanges(before, after, window.excused);
        if (changes.length > 0) this.deps.notices.raise(session, project, name, changes);
      },
    };
  }
}

/** The part of Octokit `octokitRefsApi` uses. */
export interface OctokitRefsLike {
  paginate<T>(
    fn: unknown,
    params: { owner: string; repo: string; ref: string; per_page: number },
  ): Promise<T[]>;
  rest: { git: { listMatchingRefs: unknown } };
}

/** `RefsApi` over Octokit (the server's `GithubClient.run`): branches and tags. */
export function octokitRefsApi(
  run: <T>(fn: (octokit: OctokitRefsLike) => Promise<T>) => Promise<T>,
): RefsApi {
  return {
    refs: (owner, repo) =>
      run(async (o) => {
        const out = new Map<string, string>();
        for (const prefix of ["heads", "tags"]) {
          const rows = await o.paginate<{ ref: string; object: { sha: string } }>(
            o.rest.git.listMatchingRefs,
            { owner, repo, ref: prefix, per_page: 100 },
          );
          for (const row of rows) {
            if (row.ref.startsWith(`refs/${prefix}/`)) out.set(row.ref, row.object.sha);
          }
        }
        return out;
      }),
  };
}
