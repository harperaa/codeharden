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
import { type CiAnswers, ciAnswersOf } from "./ci-answers";
import { CiPassed, checksOutcome, hardenWithoutVerification } from "./ci-checks";
import { verificationOf } from "./verification/routes";
import { servicesPorts } from "./verification/services-ports";

/**
 * Wakes a session when the checks of its open pull request finish, once per head commit:
 * - failed: always, whoever started the session. Upstream's `PrFeedbackService` tells only
 *   sessions the user started, and nobody when the pull request was first seen with its checks
 *   already finished (the sync then emits `pr.opened`, and no event about its checks).
 *   Told once every check that exists has finished; a listed one that never came doesn't hold it.
 * - passed: when the session or its project manager asked (`wake_on_checks`), once `CiPassed` says
 *   so. A request is looked at again on a timer too, because a sync that finds nothing new emits
 *   no event.
 *
 * Failures share one record per pull request with upstream's feedback, in the session's start
 * metadata: the same key keeps a head's failure from being told twice, and failures stop after
 * `PR_FEEDBACK_MAX_ROUNDS` messages, so a pull request that keeps failing can't keep its session
 * going. Verification's own status counts for neither.
 */

/** How often requests to hear of a pass are looked at again. */
const TICK_MS = 30_000;

/** Sessions that take a message now or after their turn; a stopped or ended one is left alone. */
const OPEN: ReadonlySet<SessionStatus> = new Set(["idle", "running", "waiting", "interrupted"]);

export interface CiWakeDeps {
  store: EventStore;
  repo: SessionRepo;
  settings: () => Settings;
  /** Send (or queue behind a running turn) a message from CodeDen to a session. */
  send: (sessionId: string, input: UserInput) => Promise<unknown>;
  /** Every project's open pull requests, as last synced. */
  openPrs: () => GithubPr[];
  /** Whether CI passed on a pull request's head, read from GitHub now. */
  ci: Pick<CiPassed, "count">;
  /** Kept in step on the same timer, for the Dashboard and the Verification page. */
  answers?: CiAnswers;
  log?: (message: string) => void;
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
  private timer: NodeJS.Timeout | undefined;
  private chain: Promise<void> = Promise.resolve();

  constructor(private readonly deps: CiWakeDeps) {}

  start(): void {
    if (this.unsubscribe) return;
    this.unsubscribe = this.deps.store.subscribe((events) => {
      this.chain = this.chain.then(() => this.onEvents(events));
    });
    this.timer = setInterval(() => void this.tick(), TICK_MS);
    this.timer.unref?.();
  }

  stop(): void {
    this.unsubscribe?.();
    this.unsubscribe = undefined;
    clearInterval(this.timer);
    this.timer = undefined;
  }

  /** Look again at the pull requests somebody asked about. */
  tick(): Promise<void> {
    this.chain = this.chain.then(async () => {
      if (!this.unsubscribe) return;
      for (const pr of this.deps.openPrs()) {
        if (pr.sessionId && this.askedBy(pr.sessionId, pr.number)) {
          await this.guarded(pr, () => this.passed(hardenWithoutVerification(pr)));
        }
      }
      const { answers, openPrs, ci, log } = this.deps;
      await answers?.refresh(openPrs(), ci, Date.now, log);
    });
    return this.chain;
  }

  /** How many checks passed when CI passed on this head; null when it hasn't, or can't be read. */
  async passedNow(pr: GithubPr): Promise<number | null> {
    try {
      return await this.deps.ci.count(pr);
    } catch (error) {
      this.deps.log?.(`checks of PR #${pr.number}: ${errorMessage(error)}`);
      return null;
    }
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
      const ci = hardenWithoutVerification(pr);
      await this.guarded(pr, () =>
        checksOutcome(ci) === "failed" ? this.failed(ci) : this.passed(ci),
      );
    }
  }

  /** Sends what `settle` answers; an error is logged and never stops the ones after it. */
  private async guarded(
    pr: GithubPr,
    settle: () => Promise<string | null> | string | null,
  ): Promise<void> {
    if (!pr.sessionId || (pr.state !== "open" && pr.state !== "draft")) return;
    try {
      const text = await settle();
      if (text) await this.deps.send(pr.sessionId, { text, attachments: [], from: "codeden" });
    } catch (error) {
      this.deps.log?.(`checks of PR #${pr.number}: ${errorMessage(error)}`);
    }
  }

  /** The pull request's session, while it can be woken. */
  private awake(pr: GithubPr): Session | null {
    const session = pr.sessionId ? this.deps.repo.find(pr.sessionId)?.session : undefined;
    return session && canWake(session) ? session : null;
  }

  private askedBy(sessionId: string, number: number): ChecksAsker | undefined {
    return this.deps.repo.find(sessionId)?.startMeta?.hardenChecksAsked?.[String(number)];
  }

  /** Records the failure and returns its message; null when it isn't told (again). */
  private failed(pr: GithubPr): string | null {
    const session = this.awake(pr);
    if (!session || !hearsFailures(session, this.deps.settings())) return null;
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

  /** Takes back the request and returns the message; null when nobody asked or CI hasn't passed. */
  private async passed(pr: GithubPr): Promise<string | null> {
    if (checksOutcome(pr) !== "quiet") return null;
    const waiting = this.awake(pr);
    if (!waiting || !this.askedBy(waiting.id, pr.number)) return null;
    const passed = await this.passedNow(pr);
    if (passed === null) return null;
    // Asked again after GitHub's answer: the session may have been stopped meanwhile.
    const session = this.awake(pr);
    const asked = session && this.askedBy(session.id, pr.number);
    if (!session || !asked) return null;
    const number = String(pr.number);
    this.deps.repo.setStartMeta(session.id, (m) => {
      const { [number]: _told, ...rest } = m?.hardenChecksAsked ?? {};
      return { ...(m ?? emptyMeta()), hardenChecksAsked: rest };
    });
    const who = asked === "pm" ? "Your project manager asked that you hear this." : "You asked.";
    return `CI passed on your pull request #${pr.number} (commit ${pr.headSha?.slice(0, 7)}): all ${passed} checks. ${who} Carry on with what was waiting for it; if nothing was, say so and end your turn.`;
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

/** The app's service, made on first use (`ci`: a test's scripted GitHub). */
export function ciWakeOf(s: AppServices, ci: CiWakeDeps["ci"] = ciPassedOf(s)): HardenCiWake {
  let wake = running.get(s);
  if (!wake) {
    wake = new HardenCiWake({
      ci,
      answers: ciAnswersOf(s),
      openPrs: () =>
        s.projects
          .list()
          .filter((p) => p.kind === "github" && !p.archivedAt)
          .flatMap((p) => s.github.data.prs(p.id, "open")),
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

/** `CiPassed` over verification's GitHub reads and stored lists, made on the first question. */
function ciPassedOf(s: AppServices): CiWakeDeps["ci"] {
  let ci: CiPassed | undefined;
  return {
    count: (pr) => {
      if (!ci) {
        const { github, now, log, workflows } = servicesPorts(s);
        const stored = (id: string) => verificationOf(s).settings.project(id).ciChecks;
        ci = new CiPassed({ github, now, log, stored, workflows });
      }
      return ci.count(pr);
    },
  };
}

/** Started and stopped with the Dashboard's routes, like verification: no upstream call site. */
export function startHardenCiWake(s: AppServices): void {
  ciWakeOf(s).start();
}

export function stopHardenCiWake(s: AppServices): void {
  running.get(s)?.stop();
}
