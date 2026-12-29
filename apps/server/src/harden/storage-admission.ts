/**
 * Starts refused for storage, told and recovered (#224). Wraps the storage check before a new
 * worktree (`allocate-gate.ts`, the server's `beforeAllocate`) with:
 * - one inbox item (`storage_blocked`, `HARDEN_STORAGE_INBOX_ID`) while starts are refused, or
 *   while the workspaces are past a budget nobody set (a warning: starts go ahead). It says the
 *   total against the budget and how many sessions wait, is updated only when that changes, and
 *   is resolved once a start goes ahead with nothing to warn about. One the person dismissed stays
 *   dismissed until starts worked again.
 * - the waiting reason kept on the session while the queue retries it, and cleared once it left
 *   the queue and `starting` (`keepsWaiting`, the call site in `session-service.ts`).
 * - `status()` for Settings → Storage & runners, read from the last measurement (never measured).
 * - `retryWaiting()`: queued sessions waiting on storage or a runner start again now, and
 *   sessions left in `starting` with no start in flight (a server restart in the middle of one)
 *   are launched again. `relaunchOrphans()` does the second once at server start.
 */
import {
  HARDEN_STORAGE_INBOX_ID,
  type RawEventEnvelope,
  type RetryWaitingResult,
  type Session,
  type Settings,
  type SettingsPatch,
  type StorageAdmission,
  type WorkspaceRequest,
} from "@codeden/contracts";
import type { EventStore } from "../events/store";
import { errorMessage } from "../services/errors";
import type { InboxService } from "../services/inbox-service";
import type { RunnerPort } from "../services/runner-port";
import type { SessionLauncher } from "../services/sessions/launcher";
import type { SessionRepo } from "../services/sessions/repo";
import type { SessionService } from "../services/sessions/session-service";
import { free, GiB, type StorageMeter } from "../services/sessions/storage-meter";
import { hardenAllocateGate, isStorageWaiting } from "./allocate-gate";
import { hardenRelaunchInput } from "./first-input";

export interface StorageAdmissionDeps {
  meter: StorageMeter;
  sweep: () => Promise<unknown>;
  settings: () => Settings;
  repo: SessionRepo;
  store: Pick<EventStore, "subscribe">;
  inbox: Pick<InboxService, "find" | "put" | "close">;
  /** Read when used: the services are made after this. */
  sessions: () => Pick<SessionService, "startQueued" | "launching">;
  launcher: Pick<SessionLauncher, "launch">;
  runner?: Pick<RunnerPort, "waitForConnection">;
  waitMs?: number;
  log?: (message: string) => void;
  now?: () => Date;
}

/** Sessions the "Retry waiting sessions" action and the server start may launch again. */
const LEFT = new Set<Session["status"]>(["running", "idle", "waiting", "failed", "stopped"]);
const gib = (bytes: number) => `${(bytes / GiB).toFixed(1)} GiB`;

/**
 * A settings change that carries the storage budget was made by a person (Settings → Storage &
 * runners): from then on the budget is enforced (`HardenSettings.storageBudgetSet`).
 */
export function hardenNoteBudgetSet(patch: SettingsPatch): SettingsPatch {
  if (patch.worktrees?.budgetGiB === undefined) return patch;
  return { ...patch, harden: { ...patch.harden, storageBudgetSet: true } };
}

export class HardenStorageAdmission {
  readonly gate: () => Promise<void>;
  /** The last refusal's message, until a start goes ahead. */
  private refusal: string | null = null;
  /** Starts worked since the item was dismissed: the next refusal may open it again. */
  private clearedSinceDismiss = false;
  private unsubscribe: (() => void) | undefined;

  constructor(private readonly deps: StorageAdmissionDeps) {
    this.gate = hardenAllocateGate({
      meter: deps.meter,
      sweep: deps.sweep,
      policy: () => deps.settings().worktrees,
      budgetEnforced: () => deps.settings().harden.storageBudgetSet,
      waitMs: deps.waitMs,
      log: deps.log,
      onRefused: (message) => {
        this.refusal = message;
        void this.report().catch((e) => this.log(e));
      },
      onAdmitted: (warning) => {
        this.refusal = null;
        void this.report(warning !== null).catch((e) => this.log(e));
      },
    });
  }

  /** Clear the waiting reason of sessions that left the queue and `starting`. */
  start(): void {
    this.unsubscribe = this.deps.store.subscribe((events) => {
      setImmediate(() => this.onEvents(events));
    });
  }

  stop(): void {
    this.unsubscribe?.();
  }

  /** What Settings → Storage & runners shows; read from the last measurement only. */
  async status(): Promise<StorageAdmission> {
    const { worktrees, harden } = this.deps.settings();
    const freeBytes = await free(this.deps.meter.home);
    const last = this.deps.meter.last();
    const short = freeBytes < worktrees.reserveGiB * GiB;
    const over = !!last && last.bytes >= worktrees.budgetGiB * GiB;
    const state =
      short || (over && harden.storageBudgetSet) ? "blocked" : over ? "over_default_budget" : "ok";
    return {
      state,
      reason: short
        ? "Free disk space is below the workspace reserve"
        : over
          ? "Workspace storage budget reached"
          : null,
      totalBytes: last?.bytes ?? null,
      measuredAt: last ? new Date(last.at).toISOString() : null,
      budgetGiB: worktrees.budgetGiB,
      budgetSet: harden.storageBudgetSet,
      freeBytes,
      reserveGiB: worktrees.reserveGiB,
      waiting: this.waiting().length,
      orphaned: this.orphans().length,
    };
  }

  /** Start the waiting queued sessions now and launch the orphaned ones again. */
  retryWaiting(): RetryWaitingResult {
    const sessions = this.deps.sessions();
    let retried = 0;
    for (const s of this.waiting()) {
      if (s.status !== "queued") continue;
      sessions.startQueued(s);
      retried++;
    }
    let relaunched = 0;
    for (const s of this.orphans()) if (this.relaunch(s)) relaunched++;
    if (retried || relaunched)
      this.deps.log?.(`storage: retried ${retried} waiting and relaunched ${relaunched} sessions`);
    return { retried, relaunched };
  }

  /** At server start: launch again the sessions a restart left in `starting`, once connected. */
  async relaunchOrphans(): Promise<number> {
    await this.deps.runner?.waitForConnection(120_000);
    let relaunched = 0;
    for (const s of this.orphans()) if (this.relaunch(s)) relaunched++;
    if (relaunched) this.deps.log?.(`storage: relaunched ${relaunched} sessions left starting`);
    return relaunched;
  }

  /** Queued sessions waiting on storage or a runner (not on a sign-in), and starts retrying one. */
  private waiting(): Session[] {
    const { repo } = this.deps;
    const queued = repo
      .queued()
      .filter(
        (s) =>
          s.workspace?.waiting &&
          !s.workspace.waiting.login &&
          !s.workspace.paused &&
          !repo.moving(s.id),
      );
    const retrying = repo
      .list({ status: ["starting"] })
      .filter((s) => isStorageWaiting(s.workspace?.waiting?.reason));
    return [...queued, ...retrying];
  }

  /** Sessions in `starting` whose start no longer runs in this server. */
  private orphans(): Session[] {
    const { repo } = this.deps;
    const launching = this.deps.sessions().launching;
    return repo
      .list({ status: ["starting"] })
      .filter(
        (s) =>
          !launching.has(s.id) &&
          !repo.moving(s.id) &&
          !s.workspace?.loginSince &&
          !s.workspace?.waiting?.login,
      );
  }

  /** Launch an orphaned session again, as its first start asked. */
  private relaunch(session: Session): boolean {
    const { repo, launcher } = this.deps;
    const sessions = this.deps.sessions();
    if (sessions.launching.has(session.id) || repo.get(session.id).status !== "starting")
      return false;
    const meta = repo.find(session.id)?.startMeta;
    // Its first message, unless a turn already had it (`first-input.ts`).
    const input = hardenRelaunchInput(repo, session.id);
    const fork = !session.worktreePath ? meta?.forkStart : null;
    if (fork) {
      const run = launcher
        .launch(session.id, { workspace: fork.workspace, fork: fork.fork, input })
        .finally(() => sessions.launching.delete(session.id));
      sessions.launching.set(session.id, run);
      return true;
    }
    const workspace: WorkspaceRequest =
      meta?.pending?.workspace ??
      meta?.workspaceStart ??
      (session.worktreePath
        ? { mode: "worktree", ...(session.branch ? { branch: session.branch } : {}) }
        : meta?.workspaceMode === "existing"
          ? { mode: "existing", path: session.cwd }
          : { mode: meta?.workspaceMode ?? "worktree" });
    repo.setStartMeta(session.id, (m) => ({
      ...(m ?? {
        workspaceMode: workspace.mode,
        workspaceFallback: null,
        forced: null,
        queuedBehind: [],
      }),
      pending: { workspace, ...(input ? { input } : {}) },
    }));
    // Through the queue's own start, which records it as in flight.
    repo.update(session.id, (s) => (s.status === "starting" ? { ...s, status: "queued" } : s));
    sessions.startQueued(repo.get(session.id));
    return true;
  }

  /** Put, update or resolve the one inbox item, from the current status. */
  private async report(warned = false): Promise<void> {
    const { inbox } = this.deps;
    const existing = inbox.find(HARDEN_STORAGE_INBOX_ID);
    if (!this.refusal && !warned) {
      if (existing?.status === "open") inbox.close(existing, "resolved", { startsWork: true });
      if (existing?.status === "dismissed") this.clearedSinceDismiss = true;
      return;
    }
    if (existing?.status === "dismissed" && !this.clearedSinceDismiss) return;
    const status = await this.status();
    const total =
      status.totalBytes === null
        ? "Workspaces haven't been measured yet"
        : `Workspaces use ${gib(status.totalBytes)} of a ${status.budgetGiB} GiB budget`;
    const space = `${gib(status.freeBytes)} free (reserve ${status.reserveGiB} GiB)`;
    const title = this.refusal
      ? "New sessions are waiting for workspace storage"
      : "Workspaces are over the default storage budget";
    const body = this.refusal
      ? `${this.refusal}\n\n${total}; ${space}. ${status.waiting} ${status.waiting === 1 ? "session is" : "sessions are"} waiting and start by themselves once there is room, or at once with "Retry waiting sessions" there.`
      : `${total}, which nobody set. New sessions still start. Set a budget in Settings → Storage & runners to have it enforced, or free space there.`;
    if (existing?.status === "open" && existing.title === title && existing.body === body) return;
    const now = (this.deps.now?.() ?? new Date()).toISOString();
    this.clearedSinceDismiss = false;
    inbox.put({
      id: HARDEN_STORAGE_INBOX_ID,
      kind: "storage_blocked",
      status: "open",
      priority: this.refusal ? "high" : "normal",
      notify: this.refusal ? "needs_you" : "failure",
      title,
      body,
      projectId: null,
      sessionId: null,
      threadId: null,
      itemId: null,
      requestId: null,
      issue: null,
      pr: null,
      automationRunId: null,
      createdAt: existing?.status === "open" ? existing.createdAt : now,
      updatedAt: now,
      resolvedAt: null,
      resolution: null,
    });
  }

  private onEvents(events: RawEventEnvelope[]): void {
    for (const e of events) {
      if (e.type !== "session.updated" && e.type !== "session.created") continue;
      const { session } = e.payload as { session: Session };
      if (!LEFT.has(session.status) || !isStorageWaiting(session.workspace?.waiting?.reason))
        continue;
      try {
        this.deps.repo.workspaceUpdate([session.id], (s) =>
          isStorageWaiting(s.workspace?.waiting?.reason)
            ? { ...s, workspace: { ...s.workspace, waiting: undefined } }
            : s,
        );
      } catch (error) {
        this.log(error);
      }
    }
  }

  private log(error: unknown) {
    this.deps.log?.(`storage admission: ${errorMessage(error)}`);
  }
}
