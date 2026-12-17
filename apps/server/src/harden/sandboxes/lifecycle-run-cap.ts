import type {
  CloudBackendSettings,
  CloudSandboxSummary,
  RunnerRecord,
  Session,
} from "@codeden/contracts";
import { errorMessage } from "../../services/errors";
import type { CloudExecutionBackend } from "./backend";
import { TURN_OPEN } from "./lifecycle-activity";
import {
  capNotExtended,
  PREVIEW_ROLLED_OVER,
  rolledOver,
  stoppedMessage,
} from "./lifecycle-messages";
import type { LifecycleState } from "./lifecycle-state";
import type { UsageBooking } from "./lifecycle-usage";

const MINUTE = 60_000;
/** From this long before a run's cap, the run is rolled over at the first moment no turn runs. */
const ROLLOVER_WINDOW_MS = 10 * MINUTE;
/** A run is extended once it has less than this left, while the session is active. */
const EXTEND_AHEAD_MS = 10 * MINUTE;
/** How much one extension adds. */
const EXTEND_BY_MS = 60 * MINUTE;

/**
 * A run's cap, for the lifecycle's tick (`lifecycle.ts`, design §10.1): a run nearing the
 * provider's maximum or the backend's run cap is extended while its session is active, when the
 * backend can; otherwise it is rolled over to a new run between turns, through the gate a start
 * passes. Never extended while the spending cap refuses work (review fixes 2, F5).
 */
export class RunCaps {
  /** Runs whose timeline was told they aren't extended at the spending cap (once each). */
  private readonly notExtended = new Set<string>();

  constructor(
    private readonly state: LifecycleState,
    private readonly booking: UsageBooking,
  ) {}

  private get deps() {
    return this.state.deps;
  }

  /**
   * Extend the run while active when the backend can, else roll over between turns. At the
   * spending cap (`refusal`) the run ends at its current expiry instead: its provider stops it,
   * and the sandbox is held (`stoppedByProvider`, `resume_held`); the timeline says so once.
   */
  async check(
    backend: CloudExecutionBackend,
    s: CloudSandboxSummary,
    record: RunnerRecord,
    session: Session,
    settings: CloudBackendSettings,
    active: boolean,
    refusal: string | null,
  ): Promise<void> {
    const capabilities = backend.driver.capabilities();
    const caps = [
      capabilities.maxRunMs,
      settings.runCapMinutes === null ? null : settings.runCapMinutes * MINUTE,
    ].filter((n): n is number => n !== null);
    if (caps.length === 0 || !s.runStartedAt) return;
    const now = this.state.now();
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
      if (refusal) {
        const runId = `${backend.id}/${s.name}/${s.runStartedAt}`;
        if (!this.notExtended.has(runId)) {
          this.notExtended.add(runId);
          this.state.note(session, "cap_not_extended", () => capNotExtended(refusal, expires));
        }
        return;
      }
      await backend.driver.extend(s.name, Math.min(EXTEND_BY_MS, end - expires));
      return;
    }
    const cutAt = Math.min(end, expires ?? end);
    if (cutAt - now > ROLLOVER_WINDOW_MS || TURN_OPEN.has(session.status)) return;
    const key = `${backend.id}/${s.name}`;
    const { stopping, waking } = this.state;
    if (stopping.has(key) || waking.has(session.id)) return;
    const minutes = Math.round(Math.min(...caps) / MINUTE);
    const work = this.rollOver(backend, s, record, session, minutes);
    stopping.set(key, work);
    await work.finally(() => stopping.delete(key));
  }

  /** Stop the run and start a new one, through the gate; refused, the sandbox stays stopped. */
  private async rollOver(
    backend: CloudExecutionBackend,
    s: CloudSandboxSummary,
    record: RunnerRecord,
    session: Session,
    minutes: number,
  ): Promise<void> {
    const { capacity } = this.deps.sandboxes;
    const { cloud } = this.state;
    const key = `${backend.id}/${s.name}`;
    try {
      await cloud.stopRecord(backend, record);
      this.deps.previewEnded?.(session.id, PREVIEW_ROLLED_OVER);
      capacity.setRunning(backend.id, s.name, false);
      await this.booking.book(backend, { ...s, state: "stopped" }, record, session);
      const refused = cloud.admit(backend, session.id);
      if (refused) {
        this.state.markStopped(backend.id, s.name, "run_cap_stopped");
        this.state.lastActive.delete(key);
        this.state.note(session, "run_cap_stopped", () =>
          stoppedMessage("run_cap_stopped", this.state.minutes(backend)),
        );
        return;
      }
      try {
        await cloud.relink(backend, record);
      } finally {
        capacity.release(backend.id, session.id);
      }
      capacity.setRunning(backend.id, s.name, true);
      this.state.lastActive.set(key, this.state.now());
      this.state.note(session, "rolled_over", () => rolledOver(minutes));
    } catch (error) {
      this.deps.log?.(`sandboxes: rolling over ${s.name}: ${errorMessage(error)}`);
    }
  }
}
