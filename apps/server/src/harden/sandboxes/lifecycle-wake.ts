import {
  type CloudBackendId,
  hardenSandboxRefFor,
  type RunnerRecord,
  type Session,
} from "@codeden/contracts";
import { errorMessage, ServiceError } from "../../services/errors";
import type { CloudExecutionBackend } from "./backend";
import { answerWoke, SANDBOX_STOPPED, wokenMessage } from "./lifecycle-messages";
import type { LifecycleState } from "./lifecycle-state";

/**
 * What brings a session's sandbox back, and what it may do at the spending cap:
 * - `turn`: a message (a new turn, a steer, a queued message) or a dev preview's start: refused
 *   at the cap even while the sandbox runs; it counts as activity;
 * - `answer`, `terminal`: answering the session's request, a new terminal: they count as
 *   activity and wake a stopped sandbox through the gate;
 * - `view`: the files list: wakes through the gate, isn't activity.
 */
export type WakeMode = "turn" | "answer" | "terminal" | "view";

/**
 * The lifecycle's wakes (`docs/codeharden-cloud-sandboxes.md` §10.1): a stopped sandbox is
 * resumed only through the gate a start passes (`CloudSandboxes.admit`), a wake during a stop
 * waits for it and then resumes, and a person's message, answer or keystroke calls off a stop
 * that was decided before it.
 */
export class SandboxWaker {
  constructor(private readonly state: LifecycleState) {}

  private get deps() {
    return this.state.deps;
  }

  /** A terminal was opened through this server for the session: wake its sandbox for it. */
  terminalOpened(sessionId: string, ptyId: string): Promise<void> | undefined {
    this.state.ptys.set(ptyId, sessionId);
    return this.wake(sessionId, "terminal");
  }

  /** Someone typed in a terminal: activity for its session's sandbox. Synchronous. */
  terminalInput(ptyId: string): void {
    const sessionId = this.state.ptys.get(ptyId);
    const place = sessionId ? this.state.cloudPlace(sessionId) : undefined;
    if (sessionId && place) this.state.touch(sessionId, place.key);
  }

  /**
   * Why the session's sandbox can't answer a panel now: the lifecycle stopped it (its link is
   * dropped). Null when it isn't in a cloud sandbox, or its sandbox is linked.
   */
  stoppedReason(sessionId: string): string | null {
    const place = this.state.cloudPlace(sessionId);
    if (!place) return null;
    const linked = !!this.deps.sandboxes.hub.client(place.record.id);
    const marked = !!this.state.marked(place.record.backend, place.record.sandboxRef as string);
    if (linked && !marked && !this.state.stopping.has(place.key)) return null;
    return SANDBOX_STOPPED;
  }

  /**
   * Why a new turn on the session's sandbox is refused now (the spending cap, or spending that
   * can't be counted); null when it may run. Synchronous once the backends loaded.
   */
  turnRefusal(sessionId: string): string | null {
    const place = this.state.cloudPlace(sessionId);
    const backend = place ? this.state.known.get(place.record.backend) : undefined;
    return backend ? this.deps.sandboxes.caps.refusal(backend) : null;
  }

  /**
   * Make the session's sandbox run again before a message, an answer, a terminal or the files
   * panel reaches it (`WakeMode`). A no-op for a session that isn't in a cloud sandbox, or whose
   * sandbox is linked and running with no stop in progress. A wake during a stop waits for it,
   * then resumes. Refused with the reason by the gate (the spending cap, the concurrency cap);
   * a new turn is refused at the spending cap even while the sandbox runs.
   */
  wake(sessionId: string, mode: WakeMode = "view"): Promise<void> | undefined {
    const place = this.state.cloudPlace(sessionId);
    if (!place) return undefined;
    const { session, record, key } = place;
    if (mode !== "view") this.state.touch(session.id, key);
    const backend = this.state.known.get(record.backend);
    if (mode === "turn") {
      if (!backend) return this.slowTurn(sessionId);
      const refusal = this.deps.sandboxes.caps.refusal(backend);
      if (refusal) return Promise.reject(new ServiceError(409, "spending_cap", refusal));
    }
    const inFlight = this.state.waking.get(sessionId);
    if (inFlight) return inFlight;
    const stopping = this.state.stopping.get(key);
    if (!stopping && this.linked(record)) return undefined;
    const work = (async () => {
      let stopFailed: string | null = null;
      if (stopping) {
        // A stop that failed (its provider call past its deadline, F4) is said in the answer.
        await stopping.catch((error: unknown) => {
          stopFailed = errorMessage(error);
        });
        // A rollover ends running and linked again: nothing to wake.
        if (this.linked(record)) return;
      }
      const found = backend ?? (await this.state.cloud.backend(record.backend as CloudBackendId));
      if (!found) return;
      try {
        await this.wakeRecord(found, record, session, { admitted: false, note: true });
      } catch (error) {
        if (error instanceof ServiceError) throw error;
        const earlier = stopFailed ? ` (its stop didn't finish either: ${stopFailed})` : "";
        throw new ServiceError(
          503,
          "sandbox_unavailable",
          `This session's sandbox couldn't be woken: ${errorMessage(error)}${earlier}. Try again in a minute.`,
        );
      }
    })().finally(() => this.state.waking.delete(sessionId));
    this.state.waking.set(sessionId, work);
    return work;
  }

  /** Linked and running, and not stopped on purpose. */
  private linked(record: RunnerRecord): boolean {
    const client = this.deps.sandboxes.hub.client(record.id);
    const marked = this.state.marked(record.backend, record.sandboxRef as string);
    return !marked && client?.status.state === "connected";
  }

  /** A turn before the backends were loaded: load them, then wake as usual. */
  private async slowTurn(sessionId: string): Promise<void> {
    this.state.learn(await this.state.cloud.all());
    if (this.state.known.size === 0) return;
    await this.wake(sessionId, "turn");
  }

  /**
   * An answer to the session's question or approval: when its sandbox was stopped (or is being
   * stopped) the request ended with it, so the answer wakes the sandbox and the turn continues
   * through recovery; true then (the answer itself has nothing left to reach). False when the
   * sandbox runs and the answer can go to it.
   */
  async answer(sessionId: string): Promise<boolean> {
    const place = this.state.cloudPlace(sessionId);
    if (!place) return false;
    // Stopped (or being stopped) on purpose: its link was dropped. A link that is only
    // reconnecting still holds the request, and the answer goes to it as usual.
    const stopped =
      this.state.stopping.has(place.key) ||
      !!this.state.marked(place.record.backend, place.record.sandboxRef as string) ||
      !this.deps.sandboxes.hub.client(place.record.id);
    const waking = this.wake(sessionId, "answer");
    if (waking) await waking;
    if (!stopped) return false;
    this.state.note(place.session, "answer_woke", answerWoke);
    return true;
  }

  /**
   * Resume (when stopped) and link the session's sandbox. `admitted`: the caller passed the
   * gate already and holds the session's slot; otherwise a stopped sandbox must pass it here.
   */
  async wakeRecord(
    backend: CloudExecutionBackend,
    record: RunnerRecord,
    session: Session,
    opts: { admitted: boolean; note: boolean },
  ): Promise<void> {
    const { sandboxes } = this.deps;
    const name = record.sandboxRef as string;
    const state = await backend.state(hardenSandboxRefFor(backend.id, name));
    if (state === null) {
      if (opts.admitted) sandboxes.capacity.release(backend.id, session.id);
      return;
    }
    const mark = this.state.marked(backend.id, name);
    const stopped = state !== "running";
    if (stopped && !opts.admitted) this.state.cloud.assertAdmitted(backend, session.id);
    try {
      await this.state.cloud.relink(backend, record, { resume: stopped });
    } finally {
      sandboxes.capacity.release(backend.id, session.id);
    }
    sandboxes.capacity.setRunning(backend.id, name, true);
    this.state.lastActive.set(`${backend.id}/${name}`, this.state.now());
    this.state.unmark(backend.id, name);
    if (stopped && opts.note) this.state.note(session, "woken", () => wokenMessage(mark?.reason));
  }
}
