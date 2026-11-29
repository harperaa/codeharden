import { randomUUID } from "node:crypto";
import { existsSync, readFileSync, renameSync } from "node:fs";
import type { HardenRefChange, Project, Session } from "@codeden/contracts";
import { errorMessage, ServiceError } from "../../../services/errors";
import { writeJsonAtomic } from "../atomic-file";
import type { DeadlineTimer } from "../driver-deadline";
import type { RefNotices } from "./ref-notices";

export { type NoticeInbox, RefNotices } from "./ref-notices";

/**
 * The refs of a repository around a sandbox's push window (final review, I-A; the fixes' review,
 * F2). While the token's rule is live at the provider's proxy, the placeholder works for any
 * `git-receive-pack` of the repository, and the ref updates are in the request's body, which no
 * rule can see: an agent that read the placeholder from the push's git process could update any
 * ref GitHub doesn't protect. This is detection after the fact, never prevention; rulesets are
 * the boundary.
 *
 * What it does:
 * - Every ref GitHub lists for the repository (`git/matching-refs` without a prefix: branches,
 *   tags, notes, stashes and any other namespace), read by the server itself with its own GitHub
 *   access (never through the sandbox), with a deadline (`REF_READ_MS`), outside the sandbox's
 *   policy lane: just before the rule is laid, right after it is removed, and once more
 *   `REF_LATE_MS` later (a ref update that lands after the window, such as a slow pack started
 *   inside it). `refs/pull/` is left out: GitHub writes it and refuses pushes to it.
 * - A change is explained only by the app's own pushes: the session's own branch, or another
 *   session's branch set to the very commit that session's push named (`harden.git.push`'s
 *   `commit`) while the two windows overlapped. Anything else is a finding: the session is held
 *   (`SecurityHolds`) and the person told (`RefNotices`).
 * - Fail closed: refs that can't be read before the window refuse the push (503, no rule laid);
 *   refs that can't be read after it hold the session ("the check couldn't be completed"); a late
 *   re-check that can't read them is tried once more, then holds the session too.
 * - The open and pending checks are kept in a file (`<home>/harden-sandboxes/ref-watch.json`), so a
 *   restart in the middle runs them at start.
 *
 * What it can't see: a change undone between two readings; a ref update that lands after the late
 * re-check; refs GitHub doesn't list; and pushes by people, CI or a local session in that time,
 * which it reports too (the notice says so).
 */

/** Every ref of a repository, as GitHub reports them now. */
export interface RefsApi {
  /** Full ref name (`refs/heads/…`, `refs/tags/…`, `refs/notes/…`) → the object id it points at. */
  refs(owner: string, repo: string): Promise<Map<string, string>>;
}

/** The most one reading of the refs may take. */
export const REF_READ_MS = 30_000;
/** When the refs are read once more after the window closed. */
export const REF_LATE_MS = 5 * 60_000;
/** Late re-checks that couldn't read the refs before the session is held. */
const LATE_TRIES = 2;

/** Refs GitHub writes itself and refuses pushes to (a pull request's head and merge). */
const GITHUB_OWN = /^refs\/pull\//;

/**
 * The changes between two readings, leaving out what `excused` explains (the ref and the value it
 * has now) and GitHub's own pull request refs.
 */
export function refChanges(
  before: Map<string, string>,
  after: Map<string, string>,
  excused: (ref: string, now: string | null) => boolean,
): HardenRefChange[] {
  const names = [...new Set([...before.keys(), ...after.keys()])].sort();
  return names.flatMap((ref) => {
    if (GITHUB_OWN.test(ref)) return [];
    const was = before.get(ref) ?? null;
    const now = after.get(ref) ?? null;
    if (was === now || excused(ref, now)) return [];
    return [{ ref, before: was, after: now }];
  });
}

/** A push window of this server: what it may set its branch to, and when it was open. */
interface PushMark {
  /** `owner/repo`, lower-case. */
  repo: string;
  sessionId: string;
  branch: string;
  /** The commits the push named or reported. */
  commits: string[];
  openedAt: number;
  closedAt: number | null;
}

/** A check owed: one window's reading before, compared after and later. */
interface Pending {
  id: string;
  sessionId: string;
  projectId: string | null;
  owner: string;
  repo: string;
  branch: string;
  before: Record<string, string>;
  openedAt: number;
  /** Null while the window is open. */
  closedAt: number | null;
  /** When the late re-check runs; null until the window closed. */
  dueAt: number | null;
  /** Late re-checks that couldn't read the refs. */
  failures: number;
}

export interface RefWatchDeps {
  api: () => RefsApi | null;
  notices: RefNotices;
  session(id: string): Session | undefined;
  project(id: string): Project | undefined;
  now: () => number;
  /** Deadlines and the late re-check: real (unref'd) timers by default, a test's own clock. */
  timer?: DeadlineTimer;
  /** Where open and pending checks are kept; left out, in memory only (tests). */
  file?: string;
  readMs?: number;
  lateMs?: number;
  log?: (message: string) => void;
}

/** A window opened by `before`. */
export interface RefWindow {
  /**
   * The rule is off (or the sandbox is being stopped): read the refs again and report what the
   * app's pushes don't explain, then owe the late re-check. Never throws.
   */
  close(): Promise<void>;
}

const UNREF_TIMER: DeadlineTimer = {
  set: (fire, ms) => {
    const handle = setTimeout(fire, ms);
    handle.unref?.();
    return handle;
  },
  clear: (handle) => clearTimeout(handle as ReturnType<typeof setTimeout>),
};

/** Reads a repository's refs around each push window and reports what else changed. */
export class RefWatch {
  private marks: PushMark[] = [];
  private readonly pending = new Map<string, Pending>();
  private readonly timers = new Map<string, unknown>();

  constructor(private readonly deps: RefWatchDeps) {
    this.load();
  }

  private get timer(): DeadlineTimer {
    return this.deps.timer ?? UNREF_TIMER;
  }

  /** Checks a restart left owed run now: their window's state isn't known any more. */
  private load(): void {
    const { file } = this.deps;
    if (!file || !existsSync(file)) return;
    try {
      const parsed = JSON.parse(readFileSync(file, "utf8")) as {
        pending?: Pending[];
        marks?: PushMark[];
      };
      if (!Array.isArray(parsed.pending) || !Array.isArray(parsed.marks)) {
        throw new Error("not the ref watch's file");
      }
      this.marks = parsed.marks;
      for (const p of parsed.pending) {
        this.pending.set(p.id, p);
        this.schedule(p.id, 0);
      }
    } catch (error) {
      const aside = `${file}.unreadable-${this.deps.now()}`;
      try {
        renameSync(file, aside);
      } catch {
        // Left where it is; the next write replaces it.
      }
      this.deps.log?.(
        `sandboxes: ${file} couldn't be read (set aside as ${aside}); the checks it held are lost: ${errorMessage(error)}`,
      );
    }
  }

  private save(): void {
    if (!this.deps.file) return;
    try {
      writeJsonAtomic(this.deps.file, { pending: [...this.pending.values()], marks: this.marks });
    } catch (error) {
      this.deps.log?.(`sandboxes: ${this.deps.file} couldn't be written: ${errorMessage(error)}`);
    }
  }

  /** One reading of the refs, within its deadline. */
  private read(owner: string, repo: string): Promise<Map<string, string>> {
    const api = this.deps.api();
    if (!api) return Promise.reject(new Error("GitHub isn't connected on this server"));
    const ms = this.deps.readMs ?? REF_READ_MS;
    return new Promise((resolve, reject) => {
      const handle = this.timer.set(
        () => reject(new Error(`GitHub didn't list the refs within ${Math.round(ms / 1000)} s`)),
        ms,
      );
      api.refs(owner, repo).then(
        (refs) => {
          this.timer.clear(handle);
          resolve(refs);
        },
        (error: unknown) => {
          this.timer.clear(handle);
          reject(error);
        },
      );
    });
  }

  /**
   * Read the refs before a push of `branch` (to `commit`, when the runner said). Throws 503 when
   * they can't be read in time: a window whose misuse couldn't be seen isn't opened.
   */
  async before(
    repo: { owner: string; repo: string },
    push: { branch: string; commit?: string },
    session: Session,
    project: Project,
  ): Promise<RefWindow> {
    const name = `${repo.owner}/${repo.repo}`;
    let before: Map<string, string>;
    try {
      before = await this.read(repo.owner, repo.repo);
    } catch (error) {
      throw new ServiceError(
        503,
        "sandbox_push_refused",
        `${name}'s refs couldn't be read before the push, so it wasn't made (the app reads them around every push from a sandbox, and a GitHub outage or rate limit refuses sandbox pushes): ${errorMessage(error)}`,
      );
    }
    const now = this.deps.now();
    const mark: PushMark = {
      repo: name.toLowerCase(),
      sessionId: session.id,
      branch: push.branch,
      commits: push.commit ? [push.commit] : [],
      openedAt: now,
      closedAt: null,
    };
    const pending: Pending = {
      id: randomUUID(),
      sessionId: session.id,
      projectId: project.id,
      owner: repo.owner,
      repo: repo.repo,
      branch: push.branch,
      before: Object.fromEntries(before),
      openedAt: now,
      closedAt: null,
      dueAt: null,
      failures: 0,
    };
    this.marks.push(mark);
    this.pending.set(pending.id, pending);
    this.save();
    return {
      close: async () => {
        try {
          await this.closeWindow(pending, mark);
        } catch (error) {
          this.deps.log?.(`sandboxes: refs check of ${name}: ${errorMessage(error)}`);
        }
      },
    };
  }

  private async closeWindow(p: Pending, mark: PushMark): Promise<void> {
    mark.closedAt = this.deps.now();
    p.closedAt = mark.closedAt;
    this.save();
    // Held: nothing more to see. Clear: the late re-check still looks once more.
    if ((await this.check(p, "after")) === "held") {
      this.drop(p.id);
      return;
    }
    p.dueAt = this.deps.now() + (this.deps.lateMs ?? REF_LATE_MS);
    this.save();
    this.schedule(p.id, p.dueAt - this.deps.now());
  }

  private schedule(id: string, ms: number): void {
    const old = this.timers.get(id);
    if (old !== undefined) this.timer.clear(old);
    this.timers.set(
      id,
      this.timer.set(
        () => {
          this.timers.delete(id);
          void this.late(id).catch((error: unknown) =>
            this.deps.log?.(`sandboxes: a late refs check: ${errorMessage(error)}`),
          );
        },
        Math.max(0, ms),
      ),
    );
  }

  /** The late re-check (or the check a restart left owed). */
  private async late(id: string): Promise<void> {
    const p = this.pending.get(id);
    if (!p) return;
    if ((await this.check(p, "late")) !== "unread") {
      this.drop(id);
      return;
    }
    // Couldn't read: once more, then held.
    p.failures += 1;
    p.dueAt = this.deps.now() + (this.deps.lateMs ?? REF_LATE_MS);
    this.save();
    this.schedule(id, p.dueAt - this.deps.now());
  }

  /**
   * Compare the refs now with the window's reading: `held` when the session was held (something
   * found, or the refs unreadable), `clear` when nothing was found, `unread` when a late re-check
   * couldn't read them and may try again.
   */
  private async check(p: Pending, check: "after" | "late"): Promise<"held" | "clear" | "unread"> {
    const name = `${p.owner}/${p.repo}`;
    const session = this.deps.session(p.sessionId);
    const project = p.projectId ? this.deps.project(p.projectId) : undefined;
    let now: Map<string, string>;
    const readAt = this.deps.now();
    try {
      now = await this.read(p.owner, p.repo);
    } catch (error) {
      if (check === "late" && p.failures + 1 < LATE_TRIES) return "unread";
      await this.deps.notices.raise(p.sessionId, session, project, name, {
        reason: "refs_unreadable",
        check,
        changes: [],
        detail: errorMessage(error).slice(0, 500),
      });
      return "held";
    }
    const changes = refChanges(new Map(Object.entries(p.before)), now, (ref, value) =>
      this.explained(p, ref, value, readAt),
    );
    if (changes.length === 0) return "clear";
    await this.deps.notices.raise(p.sessionId, session, project, name, {
      reason: "refs_changed",
      check,
      changes,
      detail: null,
    });
    return "held";
  }

  /**
   * Whether the app's own pushes explain `ref` now pointing at `value`: the window's own branch,
   * or a branch another window of this server set to the commit its push named while the two
   * overlapped (`readAt` is when this reading was taken).
   */
  private explained(p: Pending, ref: string, value: string | null, readAt: number): boolean {
    if (!ref.startsWith("refs/heads/")) return false;
    const branch = ref.slice("refs/heads/".length);
    if (branch === p.branch) return true;
    if (value === null) return false;
    const repo = `${p.owner}/${p.repo}`.toLowerCase();
    return this.marks.some(
      (m) =>
        m.repo === repo &&
        m.branch === branch &&
        m.commits.includes(value) &&
        m.openedAt <= readAt &&
        (m.closedAt ?? Number.POSITIVE_INFINITY) >= p.openedAt,
    );
  }

  private drop(id: string): void {
    this.pending.delete(id);
    const old = this.timers.get(id);
    if (old !== undefined) this.timer.clear(old);
    this.timers.delete(id);
    // A mark is kept while a check still owed may need it.
    const oldest = Math.min(
      Number.POSITIVE_INFINITY,
      ...[...this.pending.values()].map((x) => x.openedAt),
    );
    this.marks = this.marks.filter((m) => m.closedAt === null || m.closedAt >= oldest);
    this.save();
  }

  /** Checks owed now (tests and the page). */
  owed(): number {
    return this.pending.size;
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

/**
 * `RefsApi` over Octokit (the server's `GithubClient.run`): `git/matching-refs` without a prefix,
 * which GitHub documents as every ref of the repository, notes and stashes included ("Anything in
 * the namespace is returned, not just heads and tags"), 100 a page.
 */
export function octokitRefsApi(
  run: <T>(fn: (octokit: OctokitRefsLike) => Promise<T>) => Promise<T>,
): RefsApi {
  return {
    refs: (owner, repo) =>
      run(async (o) => {
        const out = new Map<string, string>();
        const rows = await o.paginate<{ ref: string; object: { sha: string } }>(
          o.rest.git.listMatchingRefs,
          { owner, repo, ref: "", per_page: 100 },
        );
        for (const row of rows) {
          if (typeof row?.ref === "string" && row.ref.startsWith("refs/")) {
            out.set(row.ref, row.object.sha);
          }
        }
        return out;
      }),
  };
}
