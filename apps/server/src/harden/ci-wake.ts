import {
  type ChecksAsker,
  type GithubPr,
  isFactorySession,
  type RawEventEnvelope,
  type Session,
  type SessionStatus,
  type Settings,
  type UserInput,
} from "@codeden/contracts";
import type { EventStore } from "../events/store";
import type { AppServices } from "../services/container";
import { errorMessage } from "../services/errors";
import {
  PR_FEEDBACK_MAX_ROUNDS,
  type PrFeedbackRecord,
  prFeedbackFor,
  receivesPrFeedback,
} from "../services/sessions/pr-feedback";
import type { SessionRepo, StoredStartMeta } from "../services/sessions/repo";

/**
 * Wakes a session when the checks of its open pull request finish, once per head commit:
 * - failed: always, whoever started the session. Upstream's `PrFeedbackService` tells only
 *   sessions the user started, and nobody when the pull request was first seen with its checks
 *   already finished (the sync then emits `pr.opened`, and no event about its checks).
 * - passed: when the session or its project manager asked (`wake_on_checks`).
 *
 * Both share one record per pull request in the session's start metadata: the same key keeps a
 * head's failure from being told twice, and failures stop after `PR_FEEDBACK_MAX_ROUNDS`
 * messages, so a pull request that keeps failing can't keep its session going.
 */

/** Sessions that take a message now or after their turn; a stopped or ended one is left alone. */
const OPEN: ReadonlySet<SessionStatus> = new Set(["idle", "running", "waiting", "interrupted"]);

export interface CiWakeDeps {
  store: EventStore;
  repo: SessionRepo;
  settings: () => Settings;
  /** Send (or queue behind a running turn) a message from CodeDen to a session. */
  send: (sessionId: string, input: UserInput) => Promise<unknown>;
  log?: (message: string) => void;
}

/** How a pull request's checks ended on its head commit; null while they run or there are none. */
export function checksOutcome(pr: GithubPr): "passed" | "failed" | null {
  if (!pr.headSha || pr.checks.pending > 0) return null;
  if (pr.checks.state === "failure") return "failed";
  return pr.checks.state === "success" ? "passed" : null;
}

/** Whether a session can be woken at all. */
export function canWake(session: Session): boolean {
  return session.role === "agent" && !session.archivedAt && OPEN.has(session.status);
}

/**
 * Whether a failure goes to this session. The factory follows up on its own builders, with
 * rounds of its own, and "Pass on pull request feedback" is the user's switch for sessions they
 * started.
 */
function hearsFailures(session: Session, settings: Settings): boolean {
  if (isFactorySession(session)) return false;
  return settings.sessions.prFeedback || !receivesPrFeedback(session);
}

export class HardenCiWake {
  private unsubscribe: (() => void) | undefined;
  private chain: Promise<void> = Promise.resolve();

  constructor(private readonly deps: CiWakeDeps) {}

  start(): void {
    this.unsubscribe ??= this.deps.store.subscribe((events) => {
      this.chain = this.chain.then(() => this.onEvents(events));
    });
  }

  stop(): void {
    this.unsubscribe?.();
    this.unsubscribe = undefined;
  }

  /** Resolves once the events seen so far are handled (tests). */
  idle(): Promise<void> {
    return this.chain;
  }

  /** Wake the session when this pull request's checks pass. */
  ask(sessionId: string, number: number, by: ChecksAsker): void {
    this.deps.repo.setStartMeta(sessionId, (m) => {
      const meta = m ?? emptyMeta();
      return { ...meta, hardenChecksAsked: { ...meta.hardenChecksAsked, [String(number)]: by } };
    });
  }

  private async onEvents(events: RawEventEnvelope[]): Promise<void> {
    for (const event of events) {
      if (!event.type.startsWith("pr.")) continue;
      const { pr, changes } = event.payload as { pr?: GithubPr; changes?: string[] };
      // A project's first import is old news.
      if (!pr || changes?.includes("imported")) continue;
      try {
        await this.settle(pr);
      } catch (error) {
        this.deps.log?.(`checks of PR #${pr.number}: ${errorMessage(error)}`);
      }
    }
  }

  private async settle(pr: GithubPr): Promise<void> {
    if (!pr.sessionId || (pr.state !== "open" && pr.state !== "draft")) return;
    const outcome = checksOutcome(pr);
    if (!outcome) return;
    const session = this.deps.repo.find(pr.sessionId)?.session;
    if (!session || !canWake(session)) return;
    const text = outcome === "failed" ? this.failed(session, pr) : this.passed(session, pr);
    if (text) await this.deps.send(session.id, { text, attachments: [], from: "codeden" });
  }

  /** Records the failure and returns its message; null when it isn't told (again). */
  private failed(session: Session, pr: GithubPr): string | null {
    if (!hearsFailures(session, this.deps.settings())) return null;
    const item = prFeedbackFor({
      seq: 0,
      sessionId: session.id,
      ts: pr.updatedAt,
      type: "pr.checks_failed",
      payload: { pr },
    }).find((f) => f.kind === "checks_failed");
    const record = this.record(session.id, pr.number);
    if (!item || record.keys.includes(item.key)) return null;
    if (record.rounds >= PR_FEEDBACK_MAX_ROUNDS) {
      this.deps.log?.(`checks of PR #${pr.number}: failed again after ${record.rounds} messages`);
      return null;
    }
    this.save(session.id, pr.number, record.rounds + 1, [...record.keys, item.key]);
    return item.text;
  }

  /** Takes back the request and returns the message; null when nobody asked. */
  private passed(session: Session, pr: GithubPr): string | null {
    const number = String(pr.number);
    const asked = this.deps.repo.find(session.id)?.startMeta?.hardenChecksAsked?.[number];
    if (!asked) return null;
    this.deps.repo.setStartMeta(session.id, (m) => {
      const { [number]: _told, ...rest } = m?.hardenChecksAsked ?? {};
      return { ...(m ?? emptyMeta()), hardenChecksAsked: rest };
    });
    const who = asked === "pm" ? "Your project manager asked that you hear this." : "You asked.";
    return `CI passed on your pull request #${pr.number} (commit ${pr.headSha?.slice(0, 7)}): ${pr.checks.passed} of ${pr.checks.total} checks. ${who} Carry on with what was waiting for it; if nothing was, say so and end your turn.`;
  }

  private record(sessionId: string, number: number): PrFeedbackRecord {
    const meta = this.deps.repo.find(sessionId)?.startMeta;
    return meta?.prFeedback?.[String(number)] ?? { rounds: 0, keys: [] };
  }

  private save(sessionId: string, number: number, rounds: number, keys: string[]): void {
    // Recorded before it is sent, so a repeated event can't send it twice.
    this.deps.repo.setStartMeta(sessionId, (m) => {
      const meta = m ?? emptyMeta();
      const record = { rounds, keys: keys.slice(-20) };
      return { ...meta, prFeedback: { ...meta.prFeedback, [String(number)]: record } };
    });
  }
}

const emptyMeta = (): StoredStartMeta => ({
  workspaceMode: "worktree",
  workspaceFallback: null,
  forced: null,
  queuedBehind: [],
});

const running = new WeakMap<AppServices, HardenCiWake>();

/** The app's service, made on first use. */
export function ciWakeOf(s: AppServices): HardenCiWake {
  let wake = running.get(s);
  if (!wake) {
    wake = new HardenCiWake({
      store: s.store,
      repo: s.sessionRepo,
      settings: () => s.settings.get(),
      send: (id, input) => s.sessions.send(id, { input, whenBusy: "queue" }, "codeden"),
      log: (message) => console.warn(`[codeharden] ${message}`),
    });
    running.set(s, wake);
  }
  return wake;
}

/** Started and stopped with the Dashboard's routes, like verification: no upstream call site. */
export function startHardenCiWake(s: AppServices): void {
  ciWakeOf(s).start();
}

export function stopHardenCiWake(s: AppServices): void {
  running.get(s)?.stop();
}
