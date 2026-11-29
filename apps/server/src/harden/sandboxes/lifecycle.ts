import {
  type CloudBackendSettings,
  type CloudSandboxSummary,
  hardenSandboxRefFor,
  isCloudBackendId,
  type RunnerRecord,
  type Session,
  type UsageSource,
} from "@codeden/contracts";
import { errorMessage, ServiceError } from "../../services/errors";
import type { CloudExecutionBackend } from "./backend";
import { capReachedReason } from "./cloud-sandboxes";
import type { SandboxMark } from "./ledger-db";
import { UsageBooking } from "./lifecycle-usage";
import type { SandboxNoteEvent, SandboxNotes } from "./notes";
import { sweepOrphans } from "./sweep";
import type { HardenSandboxService } from "./wrapper";

/** Statuses in which a session's turn is going (or about to): never idle, never stopped. */
const BUSY = new Set<Session["status"]>(["starting", "running", "waiting"]);

const MINUTE = 60_000;
/** From this long before a run's cap, the run is rolled over at the first moment no turn runs. */
const ROLLOVER_WINDOW_MS = 10 * MINUTE;
/** A run is extended once it has less than this left, while the session is active. */
const EXTEND_AHEAD_MS = 10 * MINUTE;
/** How much one extension adds. */
const EXTEND_BY_MS = 60 * MINUTE;

export interface LifecycleDeps {
  sandboxes: HardenSandboxService;
  /** A session by id, archived ones included; undefined when it is gone. */
  session: (id: string) => Session | undefined;
  /** People watching the session's browser panel. */
  viewers: (sessionId: string) => number;
  /** A dev preview running in the session's sandbox counts as activity (phase C5). */
  previewRunning?: (sessionId: string) => boolean;
  /** The sandbox stopped or rolled over: the session's dev preview there ended, for this reason. */
  previewEnded?: (sessionId: string, message: string) => void;
  notes: SandboxNotes | null;
  /** Start queued sessions that may start now (upstream's queue). */
  drain: () => void;
  /** Check budgets after compute was booked. */
  alerts: () => void;
  sourceOf: (session: Session) => UsageSource | null;
  now: () => number;
  log?: (message: string) => void;
}

/**
 * The cloud sandboxes' lifecycle (`docs/codeharden-cloud-sandboxes.md` §5.3, §10.1), on an
 * injected clock: `tick` (every minute) books usage, stops idle sandboxes, stops idle ones at the
 * spending cap, extends or rolls over runs near their cap, and wakes one its provider stopped
 * mid-turn; `wake` resumes a stopped sandbox for a message, a terminal or the files panel. No
 * running turn is ever stopped. Generic: everything is read from capabilities and settings.
 */
export class SandboxLifecycle {
  /** When each sandbox was last seen active, by `<backend>/<name>`. */
  private readonly lastActive = new Map<string, number>();
  private readonly waking = new Map<string, Promise<void>>();
  private readonly booking: UsageBooking;
  private ticking: Promise<void> | null = null;
  /** The lifecycle's clock: tests move it. */
  now: () => number;
  /** Tests drive `tick` and `sweep` themselves: the server's timers skip them. */
  manual = false;

  constructor(private readonly deps: LifecycleDeps) {
    this.now = deps.now;
    this.booking = new UsageBooking({
      ledger: deps.sandboxes.ledger,
      notes: () => this.deps.notes,
      sourceOf: deps.sourceOf,
      now: () => this.now(),
      log: deps.log,
    });
  }

  private get cloud() {
    return this.deps.sandboxes.cloud;
  }

  /** One pass over every backend. Concurrent calls share one pass. Never throws. */
  tick(): Promise<void> {
    this.ticking ??= this.pass().finally(() => {
      this.ticking = null;
    });
    return this.ticking;
  }

  /** Stop this install's sandboxes that no live session uses (on start and hourly). */
  sweep(): Promise<string[]> {
    return sweepOrphans({
      sandboxes: this.deps.sandboxes,
      session: this.deps.session,
      now: () => this.now(),
      stop: (backend, s, record) => this.stop(backend, s.name, record, undefined, "orphan_stop"),
      log: this.deps.log,
    });
  }

  private async pass(): Promise<void> {
    let stopped = false;
    let booked = false;
    for (const backend of await this.cloud.all()) {
      try {
        const out = await this.tickBackend(backend);
        stopped ||= out.stopped;
        booked ||= out.booked;
      } catch (error) {
        this.deps.log?.(`sandboxes: lifecycle on ${backend.id}: ${errorMessage(error)}`);
      }
    }
    if (stopped) this.deps.drain();
    if (booked) this.deps.alerts();
  }

  private async tickBackend(backend: CloudExecutionBackend) {
    const { sandboxes } = this.deps;
    const out = { stopped: false, booked: false };
    if ((await sandboxes.config.missing(backend.driver)).length > 0) return out;
    const list = await backend.driver.list();
    sandboxes.capacity.sync(
      backend.id,
      list.filter((s) => s.state === "running").map((s) => s.name),
    );
    const settings = sandboxes.config.settings(backend.driver);
    const refusal = sandboxes.caps.refusal(backend);
    for (const s of list) {
      const record = this.recordOf(backend, s.name);
      const session = record?.sessionId ? this.deps.session(record.sessionId) : undefined;
      out.booked = (await this.booking.book(backend, s, record, session)) || out.booked;
      const live = !!record && !!session && !session.archivedAt;
      if (!live || !record || !session) continue;
      if (await this.tickSandbox(backend, s, record, session, settings, refusal)) {
        out.stopped = true;
      }
      if (s.state === "running") this.booking.warnHourly(s, session, settings);
    }
    return out;
  }

  /** One live session's sandbox; true when it was stopped. */
  private async tickSandbox(
    backend: CloudExecutionBackend,
    s: CloudSandboxSummary,
    record: RunnerRecord,
    session: Session,
    settings: CloudBackendSettings,
    refusal: string | null,
  ): Promise<boolean> {
    const key = `${backend.id}/${s.name}`;
    const now = this.now();
    if (s.state !== "running") {
      // Its provider stopped it (a run cap) with a turn going: resume it, and recovery continues
      // the turn with "you were interrupted", as after a restart. A turn is never left cut off.
      if (this.marked(backend.id, s.name)) return false;
      if (BUSY.has(session.status)) {
        this.note(session, "run_cap_interrupted", runCapInterrupted);
        await this.wakeRecord(backend, record, session, { force: true }).catch((error: unknown) =>
          this.deps.log?.(`sandboxes: resuming ${s.name}: ${errorMessage(error)}`),
        );
        return false;
      }
      // Stopped between turns by its provider: it stays stopped until the next message.
      await this.stop(backend, s.name, record, session, "run_cap_stopped");
      return true;
    }
    const activity = await this.activity(record, session);
    const active = activity !== null;
    if (active || !this.lastActive.has(key)) this.lastActive.set(key, now);
    const idleMs = now - (this.lastActive.get(key) ?? now);
    // At the spending cap a dev preview alone doesn't keep the sandbox paying: it stops.
    if (refusal && activity !== "work") {
      await this.stop(backend, s.name, record, session, "spending_stop", refusal);
      return true;
    }
    if (!active && idleMs >= settings.idleStopMinutes * MINUTE) {
      await this.stop(backend, s.name, record, session, "idle_stop");
      return true;
    }
    await this.runCap(backend, s, record, session, settings, active);
    return false;
  }

  /** The run's cap: extend it while active when the backend can, else roll over between turns. */
  private async runCap(
    backend: CloudExecutionBackend,
    s: CloudSandboxSummary,
    record: RunnerRecord,
    session: Session,
    settings: CloudBackendSettings,
    active: boolean,
  ): Promise<void> {
    const capabilities = backend.driver.capabilities();
    const caps = [
      capabilities.maxRunMs,
      settings.runCapMinutes === null ? null : settings.runCapMinutes * MINUTE,
    ].filter((n): n is number => n !== null);
    if (caps.length === 0 || !s.runStartedAt) return;
    const now = this.now();
    const end = Date.parse(s.runStartedAt) + Math.min(...caps);
    const expires = s.runExpiresAt ? Date.parse(s.runExpiresAt) : null;
    if (
      active &&
      capabilities.extendRun &&
      backend.driver.extend &&
      expires !== null &&
      expires < end &&
      expires - now < EXTEND_AHEAD_MS
    ) {
      await backend.driver.extend(s.name, Math.min(EXTEND_BY_MS, end - expires));
      return;
    }
    const cutAt = Math.min(end, expires ?? end);
    if (cutAt - now > ROLLOVER_WINDOW_MS || BUSY.has(session.status)) return;
    const minutes = Math.round(Math.min(...caps) / MINUTE);
    try {
      await this.cloud.stopRecord(backend, record);
      this.deps.previewEnded?.(session.id, PREVIEW_ROLLED_OVER);
      this.deps.sandboxes.capacity.setRunning(backend.id, s.name, false);
      await this.booking.book(backend, { ...s, state: "stopped" }, record, session);
      await this.cloud.relink(backend, record);
      this.deps.sandboxes.capacity.setRunning(backend.id, s.name, true);
      this.lastActive.set(`${backend.id}/${s.name}`, this.now());
      this.note(session, "rolled_over", () => rolledOver(minutes));
    } catch (error) {
      this.deps.log?.(`sandboxes: rolling over ${s.name}: ${errorMessage(error)}`);
    }
  }

  /**
   * What keeps the session's sandbox in use: `work` (a turn, a terminal, a browser viewer),
   * else `preview` (its dev preview runs there), else null (idle).
   */
  private async activity(
    record: RunnerRecord,
    session: Session,
  ): Promise<"work" | "preview" | null> {
    if (BUSY.has(session.status)) return "work";
    if (this.deps.viewers(session.id) > 0) return "work";
    if (await this.runnerBusy(record)) return "work";
    return this.deps.previewRunning?.(session.id) ? "preview" : null;
  }

  /** A terminal or a running session in the sandbox's runner. */
  private async runnerBusy(record: RunnerRecord): Promise<boolean> {
    const client = this.deps.sandboxes.hub.client(record.id);
    if (client?.status.state !== "connected") return false;
    try {
      const status = await client.request({ name: "runner.status" }, 5_000);
      return status.ptys.length > 0 || status.sessions.some((s) => s.state === "running");
    } catch {
      return false;
    }
  }

  private recordOf(backend: CloudExecutionBackend, name: string): RunnerRecord | undefined {
    return this.deps.sandboxes
      .records()
      .find((r) => r.backend === backend.id && r.sandboxRef === name && r.state !== "deleted");
  }

  private marks(): SandboxMark[] {
    try {
      return this.deps.sandboxes.ledger.db.marks();
    } catch {
      return [];
    }
  }

  private marked(backend: string, name: string): SandboxMark | undefined {
    return this.marks().find((m) => m.backend === backend && m.sandbox === name);
  }

  /**
   * Stop a sandbox on purpose, keeping its disk: its link is dropped (nothing retries it), it is
   * marked so a restart doesn't wake it, and its session's timeline says why.
   */
  async stop(
    backend: CloudExecutionBackend,
    name: string,
    record: RunnerRecord | undefined,
    session: Session | undefined,
    event: SandboxNoteEvent,
    why?: string,
  ): Promise<void> {
    if (record) await this.cloud.stopRecord(backend, record);
    else await backend.stop(hardenSandboxRefFor(backend.id, name));
    if (session) this.deps.previewEnded?.(session.id, PREVIEW_STOPPED);
    const { sandboxes } = this.deps;
    sandboxes.capacity.setRunning(backend.id, name, false);
    this.lastActive.delete(`${backend.id}/${name}`);
    try {
      sandboxes.ledger.db.mark({
        backend: backend.id,
        sandbox: name,
        reason: event,
        at: new Date(this.now()).toISOString(),
      });
    } catch (error) {
      this.deps.log?.(`sandboxes: marking ${name} stopped: ${errorMessage(error)}`);
    }
    const s = await backend.driver.get(name).catch(() => null);
    if (s) await this.booking.book(backend, s, record, session);
    const minutes = sandboxes.config.settings(backend.driver).idleStopMinutes;
    if (session) this.note(session, event, () => stoppedMessage(event, minutes, why));
    this.deps.log?.(`sandboxes: stopped ${name} (${event})`);
  }

  /**
   * Make the session's sandbox run again before a message, a terminal or the files panel
   * reaches it. A no-op for a session that isn't in a cloud sandbox or whose sandbox is linked
   * and running. Refused with the reason at the spending cap or the concurrency cap.
   */
  wake(sessionId: string): Promise<void> | undefined {
    const running = this.waking.get(sessionId);
    if (running) return running;
    const session = this.deps.session(sessionId);
    const record = session?.runnerId
      ? this.deps.sandboxes.runnerRecord(session.runnerId)
      : undefined;
    if (!session || !record?.sandboxRef || record.state === "deleted") return undefined;
    if (!isCloudBackendId(record.backend)) return undefined;
    const client = this.deps.sandboxes.hub.client(record.id);
    const known = this.marked(record.backend, record.sandboxRef);
    if (!known && client?.status.state === "connected") return undefined;
    const id = record.backend;
    const work = (async () => {
      const backend = await this.cloud.backend(id);
      if (!backend) return;
      await this.wakeRecord(backend, record, session, { force: false });
    })().finally(() => this.waking.delete(sessionId));
    this.waking.set(sessionId, work);
    return work;
  }

  private async wakeRecord(
    backend: CloudExecutionBackend,
    record: RunnerRecord,
    session: Session,
    opts: { force: boolean },
  ): Promise<void> {
    const { sandboxes } = this.deps;
    const name = record.sandboxRef as string;
    const state = await backend.state(hardenSandboxRefFor(backend.id, name));
    if (state === null) return;
    const mark = this.marked(backend.id, name);
    const stopped = state !== "running";
    if (stopped && !opts.force) {
      const refusal = sandboxes.caps.refusal(backend);
      if (refusal) throw new ServiceError(409, "spending_cap", refusal);
      const cap = sandboxes.config.settings(backend.driver).concurrency;
      if (!sandboxes.capacity.tryHold(backend.id, session.id, cap)) {
        throw new ServiceError(409, "cap_reached", capReachedReason(backend.driver.label, cap));
      }
    }
    try {
      await this.cloud.relink(backend, record, { resume: stopped });
    } finally {
      sandboxes.capacity.release(backend.id, session.id);
    }
    sandboxes.capacity.setRunning(backend.id, name, true);
    this.lastActive.set(`${backend.id}/${name}`, this.now());
    try {
      sandboxes.ledger.db.unmark(backend.id, name);
    } catch {
      // The ledger can't be read: the mark stays, and the next wake asks the provider again.
    }
    if (stopped && !opts.force) {
      this.note(session, "woken", () => wokenMessage(mark?.reason));
    }
  }

  private note(session: Session, event: SandboxNoteEvent, message: () => string): void {
    this.deps.notes?.add(session.id, {
      event,
      message: message(),
      level: event === "spending_stop" ? "warning" : "info",
    });
  }
}

/** What a session's dev preview says once its sandbox stopped or rolled over under it. */
export const PREVIEW_STOPPED =
  "The sandbox was stopped, and its dev server with it. Restart it to run it again (that wakes the sandbox).";
export const PREVIEW_ROLLED_OVER =
  "The sandbox's run was rolled over to a new one, which ended its dev server. Restart it to run it again.";

const runCapInterrupted = () =>
  "The sandbox reached its run cap during a turn and its provider stopped it. It was resumed, and the turn continues where it was cut off.";

const rolledOver = (minutes: number) =>
  `The sandbox's run neared its ${minutes >= 120 ? `${Math.round(minutes / 60)} h` : `${minutes}-minute`} cap and was rolled over to a new run between turns. Its disk is kept; terminals and dev servers were closed.`;

function stoppedMessage(event: SandboxNoteEvent, idleMinutes: number, why?: string): string {
  switch (event) {
    case "idle_stop":
      return `The sandbox was stopped after ${idleMinutes} minutes without a turn, a terminal or a viewer. Its disk is kept; the next message wakes it.`;
    case "spending_stop":
      return `The sandbox was stopped while idle: ${why ?? "its backend reached its spending cap"}. Its disk is kept.`;
    case "page_stop":
      return "The sandbox was stopped from Settings › Sandboxes. Its disk is kept; the next message wakes it.";
    case "run_cap_stopped":
      return "The sandbox's provider stopped it between turns (its run cap). Its disk is kept; the next message wakes it.";
    default:
      return "The sandbox was stopped. Its disk is kept; the next message wakes it.";
  }
}

function wokenMessage(reason: string | undefined): string {
  const why =
    reason === "idle_stop"
      ? " after being stopped while idle"
      : reason === "spending_stop"
        ? " after a spending-cap stop"
        : "";
  return `The sandbox was woken${why}; the session resumed where it was.`;
}
