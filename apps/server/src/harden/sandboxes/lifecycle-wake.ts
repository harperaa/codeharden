import {
  type CloudBackendId,
  HARDEN_SECURITY_HOLD_CODE,
  hardenSandboxRefFor,
  type ItemOf,
  type ItemRecord,
  type RespondRequest,
  type RunnerRecord,
  type Session,
} from "@codeden/contracts";
import { errorMessage, ServiceError } from "../../services/errors";
import { type Answerer, formatAnswers } from "../../services/sessions/questions";
import type { CloudExecutionBackend } from "./backend";
import { TURN_OPEN } from "./lifecycle-activity";
import { keptByArchiveRule } from "./lifecycle-kept";
import {
  answerCarried,
  answerWoke,
  carriedContinueMessage,
  SANDBOX_KEPT,
  SANDBOX_KEPT_CODE,
  SANDBOX_STOPPED,
  wokenMessage,
} from "./lifecycle-messages";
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
    return this.kept(place.record, place.session) ? SANDBOX_KEPT : SANDBOX_STOPPED;
  }

  /**
   * The archive rule keeps the session's sandbox (archived, continued elsewhere, gone): the
   * tick's own condition (`keptByArchiveRule`, which `mustNotRun` asks too), so a wake and the
   * tick never disagree (the verification, B1). Without the tick's exemption for a held slot: a
   * slot held under the session's id never lets a wake start a kept sandbox (B8).
   */
  private kept(record: RunnerRecord, session: Session): boolean {
    return !!record.sessionId && keptByArchiveRule(this.deps.sandboxes, session);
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
   * a new turn is refused at the spending cap even while the sandbox runs. A kept sandbox
   * (`mustNotRun`'s `kept_stop`) is never woken: 409 `sandbox_kept`.
   */
  wake(sessionId: string, mode: WakeMode = "view"): Promise<void> | undefined {
    const place = this.state.cloudPlace(sessionId);
    if (!place) return undefined;
    const { session, record, key } = place;
    // A kept sandbox is never started by viewing, a terminal, a preview or a message (B1): only
    // the archive rule's own check and Delete start it, through `CloudSandboxes.admit`.
    const kept = this.kept(record, session);
    const refuseKept = () => Promise.reject(new ServiceError(409, SANDBOX_KEPT_CODE, SANDBOX_KEPT));
    if (kept && mode === "turn") return refuseKept();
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
    // Still running before the tick stops it, a kept sandbox can be read; stopped, it stays so.
    if (kept) return refuseKept();
    // A held session's sandbox stays stopped: no viewer, panel or terminal wakes it (N3).
    const held = this.deps.sandboxes.holds?.refusal(sessionId);
    if (held) return Promise.reject(new ServiceError(409, HARDEN_SECURITY_HOLD_CODE, held));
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
   * An answer to the session's question or approval. False when the sandbox runs (the answer
   * goes to it as usual), or when it is a question CodeDen asked that outlived its turn (its
   * answer goes as a message, which wakes the sandbox). Otherwise the request ended with the
   * sandbox's stop, and this is true (the caller has nothing left to deliver):
   * - a question's answer is recorded where it was asked and carried into the message the turn
   *   continues with, so the agent doesn't ask again (`carriedContinueMessage`);
   * - an approval is never applied to a re-issued call: the turn continues and the agent asks
   *   for it again.
   * Throws the gate's reason, recording nothing, when the sandbox can't be woken now.
   */
  async answer(sessionId: string, req?: RespondRequest, by: Answerer = "user"): Promise<boolean> {
    const place = this.state.cloudPlace(sessionId);
    if (!place) return false;
    // Stopped (or being stopped) on purpose: its link was dropped. A link that is only
    // reconnecting still holds the request, and the answer goes to it as usual.
    const stopped =
      this.state.stopping.has(place.key) ||
      !!this.state.marked(place.record.backend, place.record.sandboxRef as string) ||
      !this.deps.sandboxes.hub.client(place.record.id);
    // Asked before an answer is carried, which holds the session's slot (B1).
    if (stopped && this.kept(place.record, place.session)) {
      throw new ServiceError(409, SANDBOX_KEPT_CODE, SANDBOX_KEPT);
    }
    if (!stopped) {
      const waking = this.wake(sessionId, "answer");
      if (waking) await waking;
      return false;
    }
    const request = req ? this.deps.requests?.find(sessionId, req.requestId) : undefined;
    const question = request?.item.kind === "user_question" ? request.item : undefined;
    if (question?.deferred && !TURN_OPEN.has(place.session.status)) return false;
    if (request && question && req?.response.kind === "answer") {
      await this.carry(place.session, place.record, request, req.response.answers, by);
      return true;
    }
    const waking = this.wake(sessionId, "answer");
    if (waking) await waking;
    this.state.note(place.session, "answer_woke", answerWoke);
    return true;
  }

  /** Record the question's answer, carry it into the resume, and wake the sandbox. */
  private async carry(
    session: Session,
    record: RunnerRecord,
    request: ItemRecord,
    answers: Record<string, string[]>,
    by: Answerer,
  ): Promise<void> {
    const backend =
      this.state.known.get(record.backend) ??
      (await this.state.cloud.backend(record.backend as CloudBackendId));
    // Asked first, holding the session's slot, so a refusal records nothing.
    if (backend) this.state.cloud.assertAdmitted(backend, session.id);
    const item = request.item as ItemOf<"user_question">;
    try {
      // Who answered, truthfully: a project manager's answer isn't the person's (review of C7, M2).
      this.state.carried.set(session.id, carriedContinueMessage(formatAnswers(item, answers), by));
      this.deps.requests?.answer(request, answers, by);
      const waking = this.wake(session.id, "answer");
      if (waking) await waking;
    } catch (error) {
      if (backend) this.deps.sandboxes.capacity.release(backend.id, session.id);
      throw error;
    }
    this.state.note(session, "answer_carried", answerCarried);
  }

  /** The message a cut-off turn continues with, when an answer was carried for it (taken once). */
  takeCarried(sessionId: string): string | undefined {
    const message = this.state.carried.get(sessionId);
    this.state.carried.delete(sessionId);
    return message;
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
