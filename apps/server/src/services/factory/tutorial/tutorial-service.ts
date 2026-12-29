import { randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { join, resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import {
  isFactoryMode,
  type PreviewAction,
  type RawEventEnvelope,
  TUTORIAL_MOVED_ON,
  type Tutorial,
  type TutorialAnswerRequest,
} from "@codeden/contracts";
import type { EventStore } from "../../../events/store";
import { hardenTutorialHeld } from "../../../harden/tutorial-guard";
import { conflict, errorMessage } from "../../errors";
import {
  APP_FOLDER,
  APP_NAME,
  DAILY_BUDGET_USD,
  DAILY_TOKENS,
  MINUTES,
  PER_WORK,
  startsTheApp,
} from "./app";
import { leaveBehind } from "./ending";
import { readFacts } from "./facts";
import {
  advance,
  darkSince,
  type Facts,
  filedIssue,
  isUnderWay,
  moved,
  type NewMoment,
  problem,
  stopSince,
  takenOnAs,
} from "./machine";
import { missingHere, type ReadinessDeps, readyAgents } from "./readiness";
import { TutorialSteps, type TutorialStepsDeps } from "./steps";
import type { TutorialStore } from "./store";
import { WorkRecord } from "./work-record";

/**
 * The factory tutorial (§13): keeps where it is, moves it on when something really happened
 * (`machine.ts`) or the person answered, and does what a step needs (`steps.ts`). One change at a
 * time, each saved as an event, so it goes on where it was after a restart and on any device.
 * Only the UI's route reaches it: no agent's tool does.
 *
 * It looks around only while someone has it open or a step is under way. One that was abandoned
 * runs nothing: whatever happened meanwhile is taken in when the person comes back.
 */

export interface TutorialDeps extends TutorialStepsDeps {
  tutorials: TutorialStore;
  events: Pick<EventStore, "subscribe">;
  readiness: ReadinessDeps;
  /** Where new apps go (`~/codeden-projects`). */
  projectsDir: string;
  /** Look by itself as things happen (default true; tests call `look`). */
  autoLook?: boolean;
  now?: () => Date;
  log?: (message: string) => void;
}

/** What can move the tutorial on, when it is about its project (`isAbout`). */
const TELLING = /^(factory\.(loop|item)|session|project|settings)\./;
const SETTLE_MS = 100;
/** The app preview has no events, so it is watched while it is coming up. */
const WATCH_MS = 1_000;
/** Whoever has it open reads it every 20 seconds (`use-tutorial.ts` in the web app). */
const OPEN_MS = 45_000;
/** A step that waits for the network doesn't hold up a server that stops for longer. */
const STOP_MS = 5_000;

export class TutorialService {
  private readonly steps: TutorialSteps;
  private readonly record: WorkRecord;
  private chain: Promise<unknown> = Promise.resolve();
  private timer: NodeJS.Timeout | undefined;
  private nextAt = 0;
  private unsubscribe: (() => void) | undefined;
  private running = false;
  /** When someone last had it on screen. */
  private seenAt = Number.NEGATIVE_INFINITY;

  constructor(private readonly deps: TutorialDeps) {
    const { github, projects, readiness } = deps;
    this.record = new WorkRecord({ github, projects, exec: readiness.exec });
    this.steps = new TutorialSteps(deps, (t) => this.save(t), this.record);
  }

  current(): Tutorial | null {
    return this.deps.tutorials.latest();
  }

  start(): void {
    this.running = true;
    const t = this.current();
    // Whatever was being done when the server stopped isn't any more, and the app ended with it.
    if (t && (t.busy || t.appUrl)) this.save({ ...t, busy: false, appUrl: null });
    this.unsubscribe ??= this.deps.events.subscribe((events) => this.onEvents(events));
    if (t && isUnderWay(t)) this.lookSoon(WATCH_MS);
  }

  /** Resolves once nothing here uses the database any more. */
  async stop(): Promise<void> {
    this.running = false;
    this.unsubscribe?.();
    this.unsubscribe = undefined;
    clearTimeout(this.timer);
    this.timer = undefined;
    await Promise.race([this.chain, delay(STOP_MS, undefined, { ref: false })]);
  }

  /** For whoever has it on screen: as it is, and brought up to date for them right after. */
  read(): Tutorial | null {
    this.seenAt = Date.now();
    const t = this.current();
    if (t?.status === "active" && !waitsForCheck(t)) this.lookSoon(SETTLE_MS);
    return t;
  }

  /** The offer, or the tutorial that is going on or was put aside. Makes nothing. */
  open(): Promise<Tutorial> {
    this.seenAt = Date.now();
    return this.inTurn(async () => {
      const last = this.current();
      if (last?.status === "active" || last?.status === "left") {
        const t = await this.settle(
          this.deps.tutorials.save({ ...last, status: "active" }, this.now()),
        );
        // The settings may have changed since an offer was put aside.
        if (t.status === "active" && t.step === "offer") await this.renewAgents();
        if (t.status === "active") return this.current() ?? t;
        // Its project was removed meanwhile, so there is nothing to go on with.
      }
      return this.save(await this.offer());
    });
  }

  /**
   * The person's answer to the step they were asked in; anything else is refused. Leaving fits every
   * step and never waits behind another answer: what that one does is finished and kept (`save`).
   */
  async answer({ tutorialId, step, answer }: TutorialAnswerRequest): Promise<Tutorial> {
    this.seenAt = Date.now();
    if (answer.do === "leave") {
      const t = this.current();
      if (t?.id !== tutorialId || t.status !== "active")
        throw conflict("The tutorial isn't going on any more.", TUTORIAL_MOVED_ON);
      return this.save({ ...t, status: "left" });
    }
    return this.inTurn(async () => {
      const t = this.current();
      if (t?.id !== tutorialId || t.status !== "active" || t.step !== step) {
        throw conflict("The tutorial has moved on since. Nothing was changed.", TUTORIAL_MOVED_ON);
      }
      if (answer.do === "decline" && t.step === "offer")
        return this.save({ ...t, status: "declined" });
      if (answer.do === "agree" && t.step === "offer") return this.agree(t);
      if (answer.do === "start_over") return this.startOver(t);
      // CodeHarden: nothing is made or switched on while it can't go on (app previews off).
      const held = hardenTutorialHeld(this.current() ?? t, this.deps.previews, answer.do);
      if (held) return this.save(held);
      if (answer.do === "start_app") this.keepApp(t, false);
      const fresh = answer.do === "check" || answer.do === "start_app";
      return this.settle(await this.steps.answer(this.current() ?? t, answer), fresh);
    });
  }

  /** Take in what happened since the last look. */
  look(): Promise<Tutorial | null> {
    return this.inTurn(async () => {
      const t = this.current();
      return t?.status === "active" && !waitsForCheck(t) ? this.settle(t) : t;
    });
  }

  /**
   * The person started or stopped the app themselves, in the full app. Told before it is done, so
   * no look in between starts it again. Their stop lasts, also over a restart, until they start
   * it there or here (`start_app`).
   */
  appRunByPerson(projectId: string, { action }: PreviewAction): void {
    const t = this.current();
    if (t?.projectId !== projectId || (t.status !== "active" && t.status !== "left")) return;
    if (action === "stop" || action === "start") this.keepApp(t, action === "stop");
    if (this.isOpen()) this.lookSoon(WATCH_MS);
  }

  private keepApp(t: Tutorial, appStopped: boolean): void {
    if (t.appStopped === appStopped) return;
    const appUrl = appStopped ? null : t.appUrl;
    this.deps.tutorials.save({ ...t, appStopped, appUrl }, this.now());
  }

  // ---------------------------------------------------------------- the offer

  private async offer(before: NewMoment[] = []): Promise<Tutorial> {
    // The checks take a while the first time: done by the time the person has read the offer.
    void this.deps.readiness.setup.status().catch(() => undefined);
    // A folder and a name of its own, so nothing that is there already is touched.
    let n = 1;
    const suffix = (separator: string) => (n === 1 ? "" : `${separator}${n}`);
    const folder = () => join(this.deps.projectsDir, `${APP_FOLDER}${suffix("-")}`);
    while (this.isTaken(folder())) n += 1;
    const ready = await this.agents();
    const now = this.now();
    const at = now.toISOString();
    const t: Tutorial = {
      id: randomUUID(),
      status: "active",
      step: "offer",
      offer: {
        name: `${APP_NAME}${suffix(" ")}`,
        folder: folder(),
        dailyBudgetUsd: DAILY_BUDGET_USD,
        overUsd: PER_WORK.usd,
        dailyTokens: DAILY_TOKENS,
        minutes: MINUTES.from,
        minutesUpTo: MINUTES.upTo,
        ...ready,
      },
      projectId: null,
      goals: [],
      proposal: null,
      connected: null,
      appUrl: null,
      appStopped: false,
      others: [],
      limits: null,
      cost: null,
      busy: false,
      problem: null,
      moments: [],
      createdAt: at,
      updatedAt: at,
    };
    return moved(t, now, [...before, { kind: "offered" }]);
  }

  private agents = () => readyAgents(this.deps.readiness, this.deps.usage, this.deps.factory);

  /** They chose other agents while the offer stands: it says who does the work now. */
  private async renewAgents(): Promise<void> {
    const ready = await this.agents();
    const t = this.current();
    if (t?.status === "active" && t.step === "offer")
      this.save({ ...t, offer: { ...t.offer, ...ready } });
  }

  /**
   * Whether something has this place. A project keeps its place when its folder is deleted, and
   * when it was removed from CodeDen: a new one there would take over its repository and mode.
   */
  private isTaken(folder: string): boolean {
    const isHere = (path: string) => resolve(path).toLowerCase() === resolve(folder).toLowerCase();
    const known = this.deps.projects.list({ includeArchived: true });
    return existsSync(folder) || known.some((p) => isHere(p.path));
  }

  /** The one yes. It was to this folder: with something there by now, there is a new offer. */
  private async agree(t: Tutorial): Promise<Tutorial> {
    if (this.isTaken(t.offer.folder)) {
      const next = await this.offer();
      this.save({ ...t, status: "declined" });
      this.save(next);
      throw conflict(
        `Something else is in ${t.offer.folder} by now, so nothing was made. Here is the offer with another folder.`,
        "offer_changed",
      );
    }
    return this.settle(this.save(moved(t, this.now(), [{ kind: "agreed" }], { step: "ready" })));
  }

  /** The way out of whatever went wrong: this try ends as it is, and there is a new offer. */
  private async startOver(t: Tutorial): Promise<Tutorial> {
    const left = await leaveBehind(this.deps, t);
    const next = await this.offer([{ kind: "started_over", ...left }]);
    this.save({ ...t, status: "ended", problem: null, appUrl: null });
    return this.save(next);
  }

  // ---------------------------------------------------------------- moving on

  /** Moves on as far as what is true allows, doing what each step needs on the way. */
  private async settle(from: Tutorial, fresh = false): Promise<Tutorial> {
    let t = from;
    for (;;) {
      // A server that stops goes on with it when it is back.
      if (t.status !== "active" || !this.running) return t;
      const before = t;
      t = this.save(advance(t, await this.facts(t, fresh), this.now()));
      // CodeHarden: the same before a step does anything by itself.
      const held = hardenTutorialHeld(t, this.deps.previews);
      if (held) return this.save(held);
      t = await this.steps.carryOut(t, fresh);
      if (t.step === before.step) return t;
    }
  }

  private async facts(t: Tutorial, fresh: boolean): Promise<Facts> {
    const none = { project: null, app: null, change: null, scout: null };
    const missing =
      t.step === "ready"
        ? await missingHere(this.deps.readiness, { fresh }).catch((error: unknown) =>
            problem("setup", errorMessage(error)),
          )
        : null;
    if (!t.projectId) return { ...none, missing };
    const known = {
      issue: filedIssue(t),
      item: takenOnAs(t),
      darkSince: darkSince(t),
      stopSince: stopSince(t),
    };
    const facts = readFacts(this.deps, t.projectId, known);
    const { app, change } = facts;
    if (change?.stage === "merged" && app?.running)
      change.live = await this.record.isMergeIn(t.projectId, app.sha, change);
    return { ...facts, missing };
  }

  /** Saves only what changed: the log is never pruned. */
  private save(t: Tutorial): Tutorial {
    const last = this.current();
    if (last?.id !== t.id) return this.deps.tutorials.save(t, this.now());
    // They may have stopped the app, or left, while a step worked on what it had read before.
    const status = last.status === "left" && t.status === "active" ? "left" : t.status;
    const next = { ...t, status, appStopped: last.appStopped };
    return same(last, next) ? last : this.deps.tutorials.save(next, this.now());
  }

  private inTurn<T>(run: () => Promise<T>): Promise<T> {
    const next = this.chain.then(run, run);
    this.chain = next.catch(() => undefined);
    void this.chain.then(() => this.lookSoon());
    return next;
  }

  private isOpen(): boolean {
    return Date.now() - this.seenAt < OPEN_MS;
  }

  private onEvents(events: RawEventEnvelope[]): void {
    const telling = events.filter((e) => TELLING.test(e.type));
    if (telling.length === 0) return;
    const t = this.current();
    const isOffer = t?.status === "active" && t.step === "offer";
    if (isOffer && telling.some((e) => e.type.startsWith("settings.")))
      void this.inTurn(() => this.renewAgents()).catch((error: unknown) =>
        this.deps.log?.(`tutorial: ${errorMessage(error)}`),
      );
    // Before there is a project nothing here is about it, `ready` included.
    if (t?.status !== "active" || !t.projectId) return;
    const { projectId } = t;
    if ((this.isOpen() || isUnderWay(t)) && telling.some((e) => isAbout(e, projectId)))
      this.lookSoon(SETTLE_MS);
  }

  /** The next look, after `after` or else at its own pace. The earliest one counts. */
  private lookSoon(after?: number): void {
    // First of all: a stopped server has closed its database.
    if (!this.running || this.deps.autoLook === false) return;
    const wait = after ?? this.pace();
    if (wait === null) return;
    const at = Date.now() + wait;
    if (this.timer && this.nextAt <= at) return;
    clearTimeout(this.timer);
    this.nextAt = at;
    this.timer = setTimeout(() => {
      this.timer = undefined;
      this.look().catch((error: unknown) => this.deps.log?.(`tutorial: ${errorMessage(error)}`));
    }, wait);
    this.timer.unref?.();
  }

  /** How soon to look again by itself; null when an event or the person brings the next look. */
  private pace(): number | null {
    const t = this.current();
    if (t?.status !== "active" || !t.projectId || !(this.isOpen() || isUnderWay(t))) return null;
    const comingUp = t.appUrl === null && !t.appStopped && this.isStarting(t.projectId);
    const landing = t.step === "change" && t.moments.at(-1)?.kind === "merged" && !t.problem;
    return comingUp || landing ? WATCH_MS : null;
  }

  /** The app only runs for a factory, and one that failed or changed waits for the person. */
  private isStarting(projectId: string): boolean {
    const project = this.deps.projects.get(projectId);
    if (project.archivedAt !== null || !isFactoryMode(project.autonomyMode)) return false;
    const { phase, plan } = this.deps.previews.status(projectId);
    return phase !== "failed" && !(phase === "ready" && plan && !startsTheApp(plan));
  }

  private now(): Date {
    return this.deps.now?.() ?? new Date();
  }
}

/** The same but for when it was saved. */
const same = (a: Tutorial, b: Tutorial) =>
  a === b || JSON.stringify({ ...a, updatedAt: "" }) === JSON.stringify({ ...b, updatedAt: "" });

/**
 * What is missing on this computer is looked for again only when the person asks. One that was saved
 * while GitHub had to be signed in for this step goes on by itself: it doesn't any more.
 */
const waitsForCheck = (t: Tutorial) =>
  t.step === "ready" && t.problem !== null && t.problem.kind !== "github";

/** Whether an event is about the tutorial's project, or about every factory. */
function isAbout({ type, payload }: RawEventEnvelope, projectId: string): boolean {
  if (type.startsWith("settings.")) return true;
  const p = payload as {
    projectId?: string;
    project?: { id: string };
    session?: { projectId: string | null };
    item?: { projectId: string };
    loop?: { projectId: string };
  };
  const about = p.projectId ?? p.project?.id ?? (p.session ?? p.item ?? p.loop)?.projectId;
  return about === projectId;
}
