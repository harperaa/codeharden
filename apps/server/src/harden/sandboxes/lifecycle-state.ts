import {
  isCloudBackendId,
  type RunnerRecord,
  type Session,
  type UsageSource,
} from "@codeden/contracts";
import { errorMessage } from "../../services/errors";
import type { CloudExecutionBackend } from "./backend";
import type { SandboxMark } from "./ledger-db";
import type { SandboxRequests } from "./lifecycle-requests";
import type { SandboxNoteEvent, SandboxNotes } from "./notes";
import type { HardenSandboxService } from "./wrapper";

export interface LifecycleDeps {
  sandboxes: HardenSandboxService;
  /** A session by id, archived ones included; undefined when it is gone. */
  session: (id: string) => Session | undefined;
  /** People watching the session's browser panel. */
  viewers: (sessionId: string) => number;
  /** A message is on its way to the session's runner (`SessionService.isDelivering`). */
  delivering?: (sessionId: string) => boolean;
  /** A dev preview running in the session's sandbox counts as activity (phase C5). */
  previewRunning?: (sessionId: string) => boolean;
  /** The sandbox stopped or rolled over: the session's dev preview there ended, for this reason. */
  previewEnded?: (sessionId: string, message: string) => void;
  notes: SandboxNotes | null;
  /** The session's open approvals and questions, while its sandbox stops and wakes. */
  requests?: SandboxRequests;
  /** Start queued sessions that may start now (upstream's queue). */
  drain: () => void;
  /** Check budgets after compute was booked. */
  alerts: () => void;
  sourceOf: (session: Session) => UsageSource | null;
  now: () => number;
  log?: (message: string) => void;
}

/** A session in a cloud sandbox: its runner record and the sandbox's key. */
export interface CloudPlace {
  session: Session;
  record: RunnerRecord;
  /** `<backend>/<name>`. */
  key: string;
}

/**
 * What the lifecycle's tick and its wakes share for each sandbox: when it was last active, the
 * stop in progress, the person's last touch, and the ledger's marks. A stop and a wake of one
 * sandbox meet here, so they never overlap.
 */
export class LifecycleState {
  /** When each sandbox was last seen active, by `<backend>/<name>`. */
  readonly lastActive = new Map<string, number>();
  /** Wakes in progress, by session. */
  readonly waking = new Map<string, Promise<void>>();
  /** Stops (and rollovers) in progress, by `<backend>/<name>`: a wake waits for one. */
  readonly stopping = new Map<string, Promise<void>>();
  /** Bumped by each message, answer and keystroke, by session: a stop decided before it is off. */
  readonly touched = new Map<string, number>();
  /** The session of each terminal opened through this server. */
  readonly ptys = new Map<string, string>();
  /** The backends, once loaded: a turn's cap check is synchronous. */
  readonly known = new Map<string, CloudExecutionBackend>();
  /**
   * By session: the message its cut-off turn continues with once its woken sandbox's runner is
   * back, carrying the answer to the question it asked before the stop (taken by recovery).
   */
  readonly carried = new Map<string, string>();
  /** The lifecycle's clock: tests move it. */
  now: () => number;

  constructor(readonly deps: LifecycleDeps) {
    this.now = deps.now;
  }

  get cloud() {
    return this.deps.sandboxes.cloud;
  }

  learn(all: CloudExecutionBackend[]): void {
    for (const backend of all) this.known.set(backend.id, backend);
  }

  /** Activity a person caused: the idle clock restarts and a stop decided before it is off. */
  touch(sessionId: string, key: string): void {
    this.touched.set(sessionId, (this.touched.get(sessionId) ?? 0) + 1);
    if (this.lastActive.has(key)) this.lastActive.set(key, this.now());
  }

  /** The session's place, when it runs in a cloud sandbox this server made. */
  cloudPlace(sessionId: string): CloudPlace | undefined {
    const session = this.deps.session(sessionId);
    const record = session?.runnerId
      ? this.deps.sandboxes.runnerRecord(session.runnerId)
      : undefined;
    if (!session || !record?.sandboxRef || record.state === "deleted") return undefined;
    if (!isCloudBackendId(record.backend)) return undefined;
    return { session, record, key: `${record.backend}/${record.sandboxRef}` };
  }

  recordOf(backend: CloudExecutionBackend, name: string): RunnerRecord | undefined {
    return this.deps.sandboxes
      .records()
      .find((r) => r.backend === backend.id && r.sandboxRef === name && r.state !== "deleted");
  }

  /** The sandbox the lifecycle stopped on purpose, and why; undefined when it didn't. */
  marked(backend: string, name: string): SandboxMark | undefined {
    let marks: SandboxMark[];
    try {
      marks = this.deps.sandboxes.ledger.db.marks();
    } catch {
      return undefined;
    }
    return marks.find((m) => m.backend === backend && m.sandbox === name);
  }

  markStopped(backend: string, name: string, reason: SandboxNoteEvent): void {
    try {
      this.deps.sandboxes.ledger.db.mark({
        backend,
        sandbox: name,
        reason,
        at: new Date(this.now()).toISOString(),
      });
    } catch (error) {
      this.deps.log?.(`sandboxes: marking ${name} stopped: ${errorMessage(error)}`);
    }
  }

  unmark(backend: string, name: string): void {
    try {
      this.deps.sandboxes.ledger.db.unmark(backend, name);
    } catch {
      // The ledger can't be read: the mark stays, and the next wake asks the provider again.
    }
  }

  /** The idle and waiting stops of the backend, in minutes, as its notes say them. */
  minutes(backend: CloudExecutionBackend) {
    const settings = this.deps.sandboxes.config.settings(backend.driver);
    return {
      idle: settings.idleStopMinutes,
      waiting: Math.max(settings.idleStopMinutes, settings.waitingStopMinutes),
    };
  }

  note(session: Session, event: SandboxNoteEvent, message: () => string): void {
    this.deps.notes?.add(session.id, {
      event,
      message: message(),
      level:
        event === "spending_stop" || event === "resume_held" || event === "cap_not_extended"
          ? "warning"
          : "info",
    });
  }
}
