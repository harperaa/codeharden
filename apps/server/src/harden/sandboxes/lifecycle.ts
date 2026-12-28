import {
  type CloudBackendId,
  type CloudBackendSettings,
  type CloudSandboxSummary,
  hardenSandboxRefFor,
  type RespondRequest,
  type RunnerRecord,
  type Session,
} from "@codeden/contracts";
import { errorMessage } from "../../services/errors";
import type { Answerer } from "../../services/sessions/questions";
import type { CloudExecutionBackend } from "./backend";
import {
  activityOf,
  keepsAwake,
  type StopEvent,
  stopDecision,
  TURN_OPEN,
  TURN_RUNNING,
} from "./lifecycle-activity";
import { mustNotRun } from "./lifecycle-kept";
import {
  PREVIEW_STOPPED,
  reattachHeld,
  runCapHeld,
  runCapInterrupted,
  stoppedMessage,
} from "./lifecycle-messages";
import { retryMustStop } from "./lifecycle-must-stop";
import { RunCaps } from "./lifecycle-run-cap";
import { type LifecycleDeps, LifecycleState } from "./lifecycle-state";
import { checkSwapSeen } from "./lifecycle-swap";
import { UsageBooking } from "./lifecycle-usage";
import { SandboxWaker, type WakeMode } from "./lifecycle-wake";
import type { SandboxNoteEvent } from "./notes";
import { reclaimAbandoned, sweepOrphans } from "./sweep";

export { PREVIEW_ROLLED_OVER, PREVIEW_STOPPED } from "./lifecycle-messages";
export type { LifecycleDeps } from "./lifecycle-state";
export type { WakeMode } from "./lifecycle-wake";

/**
 * The cloud sandboxes' lifecycle (`docs/codeharden-cloud-sandboxes.md` §5.3, §10.1), on an
 * injected clock: `tick` (every minute) books usage, stops idle sandboxes and ones that only
 * wait on a person, stops everything but a running turn at the spending cap, extends or rolls
 * over runs near their cap, and resumes one its provider stopped mid-turn; `wake`
 * (`lifecycle-wake.ts`) resumes a stopped sandbox for a message, an answer, a terminal or the
 * files panel. A stop and a wake of one sandbox never overlap: a message that arrives while a
 * stop is being decided calls it off, and one that arrives during the stop waits for it and
 * wakes the sandbox. No running turn is ever stopped. Every resume passes the gate a start
 * passes (`CloudSandboxes.admit`).
 */
export class SandboxLifecycle {
  private readonly state: LifecycleState;
  private readonly waker: SandboxWaker;
  private readonly booking: UsageBooking;
  private readonly runCaps: RunCaps;
  private ticking: Promise<void> | null = null;
  /** Tests drive `tick` and `sweep` themselves: the server's timers skip them. */
  manual = false;

  constructor(private readonly deps: LifecycleDeps) {
    this.state = new LifecycleState(deps);
    this.waker = new SandboxWaker(this.state);
    this.booking = new UsageBooking({
      ledger: deps.sandboxes.ledger,
      notes: () => this.deps.notes,
      sourceOf: deps.sourceOf,
      now: () => this.now(),
      log: deps.log,
    });
    this.runCaps = new RunCaps(this.state, this.booking);
    // Every removal books the sandbox's last run first (archive, Delete, failed provisioning).
    deps.sandboxes.cloud.finishRun = (backend, name, record, session, opts) =>
      this.booking.finish(backend, name, record, session, opts);
    void this.cloud
      .all()
      .then((all) => this.state.learn(all))
      .catch(() => undefined);
  }

  /** The lifecycle's clock: tests move it. */
  get now(): () => number {
    return this.state.now;
  }

  set now(clock: () => number) {
    this.state.now = clock;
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

  /** The sessions reattach left stopped after a restart get a note saying why. */
  noteHeld(): void {
    for (const { sessionId, reason } of this.cloud.held.splice(0)) {
      const session = this.deps.session(sessionId);
      if (session) this.state.note(session, "resume_held", () => reattachHeld(reason));
    }
  }

  wake(sessionId: string, mode: WakeMode = "view"): Promise<void> | undefined {
    // A security notice about its sandbox's push holds the session (I-A, F1).
    if (mode === "turn") this.deps.sandboxes.holds?.assertNotHeld(sessionId);
    return this.waker.wake(sessionId, mode);
  }

  answer(sessionId: string, req?: RespondRequest, by?: Answerer): Promise<boolean> {
    this.deps.sandboxes.holds?.assertNotHeld(sessionId);
    return this.waker.answer(sessionId, req, by);
  }

  /**
   * A security hold was just raised on the session (N3): stop its cloud sandbox now, keeping its
   * disk. True when it was stopped (or already was), false when the session isn't in one. Throws
   * when the stop fails; the minute tick then tries again (`mustNotRun`).
   */
  async stopHeld(sessionId: string): Promise<boolean> {
    const place = this.state.cloudPlace(sessionId);
    if (!place) return false;
    const { record, session } = place;
    const name = record.sandboxRef as string;
    if (this.state.marked(record.backend, name)) return true;
    const backend =
      this.state.known.get(record.backend) ??
      (await this.cloud.backend(record.backend as CloudBackendId));
    if (!backend) return false;
    await this.stop(backend, name, record, session, "hold_stop");
    return true;
  }

  /** A warning in the session's timeline about its security (C8, the final review's I-A). */
  securityNote(sessionId: string, message: string): void {
    this.deps.notes?.add(sessionId, { event: "ref_notice", message, level: "warning" });
  }

  /** The message a turn cut off by a stop continues with, when an answer was carried for it. */
  continueMessage(sessionId: string): string | undefined {
    return this.waker.takeCarried(sessionId);
  }

  terminalOpened(sessionId: string, ptyId: string): Promise<void> | undefined {
    return this.waker.terminalOpened(sessionId, ptyId);
  }

  terminalInput(ptyId: string): void {
    this.waker.terminalInput(ptyId);
  }

  stoppedReason(sessionId: string): string | null {
    return this.waker.stoppedReason(sessionId);
  }

  turnRefusal(sessionId: string): string | null {
    return this.deps.sandboxes.holds?.refusal(sessionId) ?? this.waker.turnRefusal(sessionId);
  }

  private async pass(): Promise<void> {
    let stopped = false;
    let booked = false;
    let all: CloudExecutionBackend[];
    try {
      all = await this.cloud.all();
    } catch (error) {
      this.deps.log?.(`sandboxes: lifecycle: ${errorMessage(error)}`);
      return;
    }
    this.state.learn(all);
    for (const backend of all) {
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
    // Sandboxes that must stop are stopped again until their provider confirms it (I-B).
    out.stopped = await retryMustStop(
      {
        book: sandboxes.injection?.mustStop,
        recordOf: (b, name) => this.state.recordOf(b, name),
        session: (id) => this.deps.session(id),
        stop: (...args) => this.stop(...args),
        confirmed: (b, name) => sandboxes.injection?.lanes.reopen({ backend: b, name }),
        log: this.deps.log,
      },
      backend,
    );
    if ((await sandboxes.config.missing(backend.driver)).length > 0) return out;
    const listed = await backend.listOwn();
    // A create given up on that the provider finished anyway goes now, not at the hourly sweep.
    const gone = new Set(
      await reclaimAbandoned({ sandboxes, log: this.deps.log }, backend, listed),
    );
    const list = listed.filter((s) => !gone.has(s.name));
    sandboxes.capacity.sync(
      backend.id,
      list.filter((s) => s.state === "running").map((s) => s.name),
    );
    const settings = sandboxes.config.settings(backend.driver);
    for (const s of list) {
      // One sandbox's failure (a provider call past its deadline, F4) ends its own step only.
      try {
        await this.tickOne(backend, s, settings, out);
      } catch (error) {
        this.deps.log?.(`sandboxes: lifecycle on ${s.name}: ${errorMessage(error)}`);
      }
    }
    return out;
  }

  private async tickOne(
    backend: CloudExecutionBackend,
    s: CloudSandboxSummary,
    settings: CloudBackendSettings,
    out: { stopped: boolean; booked: boolean },
  ): Promise<void> {
    const record = this.state.recordOf(backend, s.name);
    const session = record?.sessionId ? this.deps.session(record.sessionId) : undefined;
    out.booked = (await this.booking.book(backend, s, record, session)) || out.booked;
    // Kept for an archived, handed-off or gone session, or held: stopped now, never deleted (N0, N3).
    const must = record ? mustNotRun(this.deps.sandboxes, record, session) : null;
    if (must) {
      if (s.state === "running") {
        await this.stop(backend, s.name, record, session, must);
        out.stopped = true;
      }
      return;
    }
    if (!record || !session) return;
    // Asked per sandbox, after booking it: what was just booked counts.
    const refusal = this.deps.sandboxes.caps.refusal(backend);
    if (await this.tickSandbox(backend, s, record, session, settings, refusal)) {
      out.stopped = true;
    }
    if (s.state === "running") {
      this.booking.warnHourly(s, session, settings);
      // A key at the proxy seen swapped on a real turn (final review, minor 3).
      checkSwapSeen({
        sandboxes: this.deps.sandboxes,
        backend,
        name: s.name,
        session,
        now: this.now(),
        note: (message) => this.deps.notes?.add(session.id, { event: "proxy_confirmed", message }),
      });
    }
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
    const touched = this.state.touched.get(session.id) ?? 0;
    if (s.state !== "running") return this.stoppedByProvider(backend, s, record, session);
    const activity = activityOf({
      status: session.status,
      delivering: this.deps.delivering?.(session.id) ?? false,
      viewers: this.deps.viewers(session.id),
      previewRunning: this.deps.previewRunning?.(session.id) ?? false,
      // The runner's own claim: never asked at the cap, where it can't count.
      runnerTerminals: refusal ? false : await this.runnerTerminals(record),
    });
    const now = this.now();
    const { lastActive } = this.state;
    if (keepsAwake(activity) || !lastActive.has(key)) lastActive.set(key, now);
    const idleMs = now - (lastActive.get(key) ?? now);
    const event = stopDecision({ activity, atCap: refusal !== null, idleMs, settings });
    if (event) {
      return this.stopUnlessTouched(backend, s.name, record, session.id, touched, event, refusal);
    }
    await this.runCaps.check(backend, s, record, session, settings, activity !== null, refusal);
    return false;
  }

  /**
   * Its provider stopped it: with a turn open, resume it through the gate and recovery continues
   * the turn ("you were interrupted"); refused at the spending cap, it stays stopped with the
   * reason (the next message wakes it once the cap allows). Between turns it stays stopped.
   */
  private async stoppedByProvider(
    backend: CloudExecutionBackend,
    s: CloudSandboxSummary,
    record: RunnerRecord,
    session: Session,
  ): Promise<boolean> {
    if (this.state.marked(backend.id, s.name)) return false;
    // A held session's turn isn't continued (F1): its sandbox stays stopped.
    if (!TURN_OPEN.has(session.status) || this.deps.sandboxes.holds?.refusal(session.id)) {
      await this.stop(backend, s.name, record, session, "run_cap_stopped");
      return true;
    }
    const refused = this.cloud.admit(backend, session.id);
    if (refused?.code === "spending_cap") {
      await this.stop(backend, s.name, record, session, "resume_held", refused.reason);
      return true;
    }
    // The concurrency cap: tried again at the next tick.
    if (refused) return false;
    this.state.note(session, "run_cap_interrupted", runCapInterrupted);
    await this.waker
      .wakeRecord(backend, record, session, { admitted: true, note: false })
      .catch((error: unknown) =>
        this.deps.log?.(`sandboxes: resuming ${s.name}: ${errorMessage(error)}`),
      );
    return false;
  }

  /**
   * Stop as decided, unless a message, an answer or a keystroke came since the decision, or the
   * session's turn started meanwhile: then the stop is off. The check and the claim on the
   * sandbox (`stopping`) are one synchronous step, so a wake that comes after sees the stop.
   */
  private async stopUnlessTouched(
    backend: CloudExecutionBackend,
    name: string,
    record: RunnerRecord,
    sessionId: string,
    touched: number,
    event: StopEvent,
    refusal: string | null,
  ): Promise<boolean> {
    if ((this.state.touched.get(sessionId) ?? 0) !== touched) return false;
    const fresh = this.deps.session(sessionId);
    if (!fresh) return false;
    if (TURN_RUNNING.has(fresh.status) || this.deps.delivering?.(sessionId)) return false;
    if (event === "idle_stop" && fresh.status === "waiting") return false;
    await this.stop(backend, name, record, fresh, event, refusal ?? undefined);
    return true;
  }

  /** The runner says a terminal is open: its claim, which only ever counts as `held`. */
  private async runnerTerminals(record: RunnerRecord): Promise<boolean> {
    const client = this.deps.sandboxes.hub.client(record.id);
    if (client?.status.state !== "connected") return false;
    try {
      const status = await client.request({ name: "runner.status" }, 5_000);
      return status.ptys.length > 0;
    } catch {
      return false;
    }
  }

  /**
   * Stop a sandbox on purpose, keeping its disk: it is marked first (so a restart, even one in
   * the middle of the stop, doesn't wake it), its link is dropped (nothing retries it), and its
   * session's timeline says why. One stop of a sandbox at a time; a wake waits for it.
   */
  stop(
    backend: CloudExecutionBackend,
    name: string,
    record: RunnerRecord | undefined,
    session: Session | undefined,
    event: SandboxNoteEvent,
    why?: string,
  ): Promise<void> {
    const key = `${backend.id}/${name}`;
    const { stopping } = this.state;
    const running = stopping.get(key);
    if (running) return running;
    const work = this.stopNow(backend, name, record, session, event, why).finally(() =>
      stopping.delete(key),
    );
    stopping.set(key, work);
    return work;
  }

  private async stopNow(
    backend: CloudExecutionBackend,
    name: string,
    record: RunnerRecord | undefined,
    session: Session | undefined,
    event: SandboxNoteEvent,
    why?: string,
  ): Promise<void> {
    const { sandboxes } = this.deps;
    this.state.markStopped(backend.id, name, event);
    try {
      if (record) await this.cloud.stopRecord(backend, record);
      else await backend.stop(hardenSandboxRefFor(backend.id, name));
    } catch (error) {
      // Not stopped: it isn't marked either, so nothing takes it for stopped.
      this.state.unmark(backend.id, name);
      throw error;
    }
    if (session) this.deps.previewEnded?.(session.id, PREVIEW_STOPPED);
    sandboxes.capacity.setRunning(backend.id, name, false);
    this.state.lastActive.delete(`${backend.id}/${name}`);
    const s = await backend.driver.get(name).catch(() => null);
    if (s) await this.booking.book(backend, s, record, session);
    if (session) {
      this.state.note(session, event, () =>
        event === "resume_held"
          ? runCapHeld(why ?? "its backend can't start paid work now")
          : stoppedMessage(event, this.state.minutes(backend), why),
      );
      // Stopped to save cost: its open approvals and questions in the inbox say so.
      if (event === "idle_stop" || event === "waiting_stop") {
        this.deps.requests?.stopped(session.id);
      }
    }
    this.deps.log?.(`sandboxes: stopped ${name} (${event})`);
  }
}
