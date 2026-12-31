import {
  type ActedForOwner,
  type AllowLargePullRequestInput,
  type Project,
  ReviewVerdict,
  truncateReviewSummary,
  type VerificationFinding,
  type VerificationLocalTestsInput,
  type VerificationModeView,
  type VerificationOverride,
  type VerificationReviewByClass,
  type VerificationReviewSubmission,
  type VerificationSizeAllowedBy,
  type VerificationStartNewResult,
} from "@codeden/contracts";
import { conflict, errorMessage, notFound } from "../../services/errors";
import { type ActiveRun, REVIEW_WORK_KEY_PREFIX } from "./active-run";
import { Admission } from "./admission";
import { afterRunPass, owedListing, reportLate } from "./alert-run";
import { settleClosedPr, settleSwitchedOff, sweepClosedPrs } from "./closed-pr";
import { followUpOpenPrs } from "./conflict-follow-up";
import { RunDriver } from "./driver";
import { isSync, keepLessons, mergedAfterEnd, ownershipOf, revertEscape } from "./facts";
import { fixForwardCandidates } from "./fix-forward";
import { runIntake } from "./intake";
import { startNewRecord } from "./lesson-import";
import { type ManagerMerge, ManagerMerges } from "./merge-gate";
import { MergeKeeper } from "./merge-keeper";
import { ModeChoices, noticeDefaultOn, withChoice } from "./mode-choice";
import { OutsideReview } from "./outside-review";
import { seenTools } from "./outside-tools";
import { type PageCtx, regressionEscapes } from "./page-actions";
import type { VerificationPorts } from "./ports";
import { type PreflightRequest, type PreflightResult, runPreflight } from "./preflight";
import { latestPerCheck, VerificationRecordDb } from "./record-db";
import { Recorder } from "./recorder";
import { resumeRuns } from "./recovery";
import { type RequestResult, requestRun } from "./request";
import { RestartReviews } from "./restart-review";
import { recordReview } from "./review-plan";
import { qualifies } from "./rules";
import { RunEnd } from "./run-end";
import { VerificationSettingsStore } from "./settings";
import { allowLarge } from "./size-allowance";
import { StatusOutbox } from "./status-outbox";
import { Tracker } from "./track/tracker";
import { VerifiedFiles } from "./verified-files";

const FACTORY_MODES = new Set(["software_factory", "dark_factory"]);
/**
 * How long the mode trusts a "doesn't qualify" answer for a head (a draft, another base branch,
 * not owned): a retargeted or readied pull request is looked at again after it, even without a
 * push.
 */
export const RECHECK_MS = 10 * 60_000;
/** Why the mode is off and can't be turned on: the switch's tooltip and the 409's message. */
const NOT_A_FACTORY =
  "Verification mode works only while the project is a software or dark factory.";
/** The same for a factory whose work is kept on this computer: there is no CI or status to read. */
const NOT_ON_GITHUB = "Verification mode works only in a project on GitHub.";

export type { RequestResult } from "./request";

/**
 * Verification mode and the on-request path (`docs/codeharden-verification-design.md` §3.1,
 * phase 2a): which pull requests are verified, one full run per head, the reviewer's verdict,
 * and the mode the PM strip's switch sets. The record is `<home>/harden-verification.db`; a
 * record that can't be used starts no run and turns no status green.
 */
export class VerificationService {
  readonly db: VerificationRecordDb;
  readonly settings: VerificationSettingsStore;
  readonly status: StatusOutbox;
  /** Follows GitHub's checks, releases, nightly runs and syncs (`track/`); null without a port. */
  readonly tracker: Tracker | null;
  private readonly choices: ModeChoices;
  private readonly recorder: Recorder;
  private readonly end: RunEnd;
  private readonly driver: RunDriver;
  private readonly admission: Admission;
  private readonly outside: OutsideReview;
  /** Verified pull requests kept mergeable after each merge (phase 4b). */
  readonly keeper: MergeKeeper;
  /** Managers' merges for the owner that verification couldn't pass (`merge-gate.ts`). */
  readonly managerMerges = new ManagerMerges(this);
  /** Reviews no provider could take, started again once one can. */
  private readonly restarts: RestartReviews;
  /** Verified heads' files, for the merge order (phase 4b). */
  private readonly verifiedFiles: VerifiedFiles;
  private readonly active = new Map<string, ActiveRun>();
  /** Pull requests looked at for the mode, by `<project>:<number>`: the head, and why not. */
  private readonly considered = new Map<
    string,
    { head: string | null; kind: string; at: number }
  >();
  private readonly considering = new Set<string>();
  /** `regression` issues' pull requests that weren't an escape yet, and when they were asked. */
  private readonly regressionAsked = new Map<string, number>();
  /** A regression pass is under way (`regressions`). */
  private regressing = false;
  /** Merges read for fix-forward candidates (`projectId#number`). */
  private readonly fixForwardLooked = new Set<string>();
  /** Projects whose merged and closed pull requests were settled since the start (`sweepClosed`). */
  private readonly swept = new Set<string>();
  /** The reset in flight (`startNew`), shared by every request made while it runs. */
  private resetting: Promise<VerificationStartNewResult> | null = null;
  /** Bumped by each new record: a write begun before it is dropped. */
  private generation = 0;

  constructor(
    private readonly ports: VerificationPorts,
    home: string,
  ) {
    this.db = new VerificationRecordDb({ home, log: ports.log });
    this.settings = new VerificationSettingsStore(home);
    this.choices = new ModeChoices(this.settings, this.db);
    this.tracker = ports.track
      ? new Tracker({
          ports,
          track: ports.track,
          db: this.db,
          modeActive: (id) => this.modeActive(id),
          listed: (id) => this.settings.project(id).ciChecks?.names ?? [],
        })
      : null;
    this.recorder = new Recorder(this.db, ports.now);
    this.status = new StatusOutbox(ports, this.db);
    this.end = new RunEnd(
      ports,
      this.recorder,
      this.db,
      this.status,
      (a, state) => {
        this.active.delete(a.run.id);
        // A head whose run ended `error` may be tried again (`ERROR_RETRIES`).
        if (state === "error") this.considered.delete(`${a.run.projectId}:${a.run.prNumber}`);
      },
      (id) => this.modeActive(id),
      (projectId, number) => this.mergedAfterEnd(projectId, number),
      (id) => this.choices.of(id).chosen,
    );
    this.outside = new OutsideReview(ports, this.db);
    this.driver = new RunDriver(
      ports,
      this.recorder,
      this.end,
      (projectId, number) => void this.consider(projectId, number),
      this.outside,
      this.db,
      (projectId) => this.settings.project(projectId).outsideReviewers.names,
    );
    this.admission = new Admission({
      ports,
      db: this.db,
      settings: this.settings,
      recorder: this.recorder,
      end: this.end,
      driver: () => this.driver,
      active: this.active,
      modeActive: (id) => this.modeActive(id),
    });
    this.keeper = new MergeKeeper(() => ({
      ports: this.ports,
      db: this.db,
      recorder: this.recorder,
      modeActive: (id) => this.modeActive(id),
    }));
    this.restarts = new RestartReviews(() => {
      // Asked after every wait: a new record started meanwhile gets nothing of this pass.
      const generation = this.generation;
      return {
        ports: this.ports,
        db: this.db,
        admission: this.admission,
        modeActive: (id) => this.modeActive(id),
        live: () => this.generation === generation && this.resetting === null,
      };
    });
    this.verifiedFiles = new VerifiedFiles(ports, () => this.db);
  }

  private mergedAfterEnd(projectId: string, number: number): Promise<void> {
    const managed = this.managerMerges.of.bind(this.managerMerges);
    return mergedAfterEnd(this.ports, this.db, this.recorder, projectId, number, managed);
  }

  /** A manager's merge past a verification that couldn't finish (`merge-gate.ts`). */
  recordOverride(
    pr: { projectId: string; number: number; head: string },
    checks: VerificationOverride["checks"],
    by: ManagerMerge,
  ): VerificationOverride {
    const on = { projectId: pr.projectId, prNumber: pr.number, headSha: pr.head };
    return this.recorder.override(on, "merged_unverified", checks, by.reason, by.through);
  }

  /** Whether a session runs in a sandbox, where an outside pull request is reviewed. */
  inSandbox(sessionId: string): boolean {
    return this.ports.sessions.place(sessionId) === "sandbox";
  }

  private project(projectId: string): Project | null {
    return this.ports.projects().find((p) => p.id === projectId) ?? null;
  }

  /** On (a person's choice, or nobody chose), and the project is a factory on GitHub. */
  modeActive(projectId: string): boolean {
    return this.blockedBy(projectId) === null && this.choices.of(projectId).mode;
  }

  /**
   * The mode could apply, but whether someone switched it off can't be read (the settings or the
   * record; `mode-choice.ts`). It verifies nothing then, and a manager doesn't take it for off.
   */
  modeUnknown(projectId: string): boolean {
    const { mode, chosen } = this.choices.of(projectId);
    return this.blockedBy(projectId) === null && !mode && !chosen;
  }

  /** The mode as chosen, or its default when nobody chose (`mode-choice.ts`). */
  mode(projectId: string): boolean {
    return this.choices.of(projectId).mode;
  }

  /** Why the mode can't apply to the project; null when it can. */
  private blockedBy(projectId: string): string | null {
    const project = this.project(projectId);
    if (!project || !FACTORY_MODES.has(project.autonomyMode)) return NOT_A_FACTORY;
    return this.ports.github.isGithubProject(projectId) ? null : NOT_ON_GITHUB;
  }

  modeView(projectId: string): VerificationModeView {
    const settings = this.settings.project(projectId);
    const { mode, chosen } = this.choices.of(projectId);
    const blocked = this.blockedBy(projectId);
    const status = this.db.status();
    return {
      projectId,
      mode,
      chosen,
      active: mode && blocked === null && status.state === "ok",
      blocked,
      record: status.reason,
      reviewByClass: settings.reviewByClass,
      localTests: settings.localTests,
    };
  }

  /**
   * A person's local test commands (the settings route, this computer only, with `confirm: true`;
   * phase 4b). Never read from the repository, never set by an agent: no MCP tool reaches it.
   * Both null turns local tests off. A run already started keeps the commands it began with.
   */
  setLocalTests(projectId: string, tests: VerificationLocalTestsInput): VerificationModeView {
    const current = this.settings.project(projectId);
    const now = this.ports.now();
    const off = tests.test === null && tests.testRelated === null;
    const localTests = { ...tests, confirmedAt: off ? null : now.toISOString() };
    this.settings.setProject(projectId, { ...current, localTests }, now);
    return this.modeView(projectId);
  }

  /**
   * A person's reviewer per change class (the settings route, this computer only; phase 4b),
   * replaced whole; no MCP tool reaches it. A run already started keeps the reviewer it recorded.
   */
  setReviewByClass(projectId: string, byClass: VerificationReviewByClass): VerificationModeView {
    const current = this.settings.project(projectId);
    this.settings.setProject(projectId, { ...current, reviewByClass: byClass }, this.ports.now());
    return this.modeView(projectId);
  }

  /**
   * A person's switch (the settings route, this computer only), or a manager's on the owner's
   * words (`through`; `owner-grants/`), which is the owner's choice too; no other session reaches
   * it. Turning it on needs a software or dark factory on GitHub; turning it off is always
   * allowed, so a setting stored on before the project left factory mode can still be cleared.
   */
  setMode(projectId: string, mode: boolean, through?: ActedForOwner): VerificationModeView {
    const blocked = this.blockedBy(projectId);
    if (mode && blocked) throw conflict(blocked, "verification_not_factory");
    // Choosing what the default already gives is a choice too: it is kept when a default changes.
    const before = this.choices.of(projectId);
    if (!before.chosen || before.mode !== mode) {
      const now = this.ports.now();
      this.settings.setProject(
        projectId,
        withChoice(this.settings.project(projectId), mode, now),
        now,
      );
      try {
        this.db.append({
          projectId,
          at: this.ports.now().toISOString(),
          kind: "mode.changed",
          payload: { mode, by: "person", ...(through ? { through } : {}) },
        });
      } catch (error) {
        this.ports.log(`verification: record the mode change: ${errorMessage(error)}`);
      }
    }
    if (!mode && before.mode && this.db.status().state === "ok") {
      void settleSwitchedOff(this.closedCtx(), projectId, false).catch((error: unknown) =>
        this.ports.log(`verification: settle after switching off: ${errorMessage(error)}`),
      );
    }
    return this.modeView(projectId);
  }

  /**
   * Start a new record (a person's action, this computer only). New admissions are held and those
   * in flight finish first; every run in flight is let go: marked ended (so a step still running
   * records nothing and a reviewer whose start is pending is stopped when it returns) and its
   * reviewer stopped. Then the old file is set aside and its lessons carried over.
   */
  startNew(): Promise<VerificationStartNewResult> {
    // One at a time, whole: a second request while one runs shares it, so nothing reopens
    // admission (or swaps the file again) before the reset that owns it has finished.
    this.resetting ??= this.resetRecord().finally(() => {
      this.resetting = null;
    });
    return this.resetting;
  }

  private async resetRecord(): Promise<VerificationStartNewResult> {
    await this.admission.drain();
    try {
      // Work begun against the old record (a verdict waiting on GitHub) checks this before it
      // writes, so nothing of a retired run lands in the new file.
      this.generation += 1;
      const runs = [...this.active.values()];
      this.active.clear();
      this.considered.clear();
      // The new record has no candidates: the merges are read again for it.
      this.fixForwardLooked.clear();
      this.keeper.clear();
      this.tracker?.clear();
      this.verifiedFiles.clear();
      for (const a of runs) {
        a.ended = true;
        if (a.reviewer) await this.ports.sessions.stop(a.reviewer.sessionId).catch(() => undefined);
      }
      return startNewRecord(this.db, this.ports.now());
    } finally {
      this.admission.release();
    }
  }

  /** After a restart (`recovery.ts`): own runs go on; outside runs end and are never resumed. */
  resume(): Promise<void> {
    return resumeRuns({
      ports: this.ports,
      db: this.db,
      settings: this.settings,
      end: this.end,
      active: this.active,
      project: (id) => this.project(id),
    });
  }

  /**
   * One pass: statuses GitHub refused are tried again, every active run takes a step, and mode
   * projects' open pull requests are looked at.
   */
  async tick(): Promise<void> {
    await this.status.retry();
    await this.sweepClosed();
    await Promise.all([...this.active.values()].map((a) => this.driver.step(a)));
    if (this.resetting === null) await this.keeper.tick();
    // The merge order's files: each verified head's, read once (phase 4b).
    if (this.resetting === null) await this.verifiedFiles.fill();
    await this.regressions();
    // Whatever the mode says: a run a PM asked for starts again too.
    await this.restarts.tick();
    if (this.db.status().state === "ok") {
      for (const p of this.ports.projects()) {
        if (this.ports.github.isGithubProject(p.id)) await followUpOpenPrs(this.closedCtx(), p.id);
      }
    }
    for (const project of this.ports.projects()) {
      if (!this.modeActive(project.id) || !this.ports.github.isGithubProject(project.id)) continue;
      if (!this.choices.of(project.id).chosen) {
        noticeDefaultOn(this.ports, this.settings, project.id, project.name);
      }
      const tools = this.settings.project(project.id).outsideReviewers.names;
      const open = this.ports.github.openPrs(project.id);
      for (const pr of open) {
        await this.consider(project.id, pr.number);
        if (this.db.status().state !== "ok") continue;
        // Asked after every wait: a new record started meanwhile gets nothing of this pass.
        const generation = this.generation;
        const ctx = {
          ports: this.ports,
          db: this.db,
          outside: this.outside,
          admission: this.admission,
          active: this.active,
          live: () => this.generation === generation && this.resetting === null,
          tools: (id: string) => this.settings.project(id).outsideReviewers.names,
        };
        await afterRunPass(ctx, project, pr.number, tools).catch((error: unknown) =>
          this.ports.log(`verification: #${pr.number}: outside review: ${errorMessage(error)}`),
        );
      }
      await this.reportClosed(project.id, new Set(open.map((p) => p.number)));
    }
  }

  private closedCtx() {
    return { ports: this.ports, db: this.db, status: this.status };
  }

  /**
   * Once per project after a start: what a switched-off mode left pending is finished, the items of pull requests that merged or closed while no
   * run was going (before this version, or while the app was stopped) are resolved, and their
   * statuses finished (`closed-pr.ts`). A project whose reads didn't all answer is tried again.
   */
  private async sweepClosed(): Promise<void> {
    if (this.db.status().state !== "ok") return;
    for (const project of this.ports.projects()) {
      if (this.swept.has(project.id) || !this.ports.github.isGithubProject(project.id)) continue;
      let whole = await sweepClosedPrs(this.closedCtx(), project.id);
      // Switched off while the app couldn't tell GitHub, or before it told it at all. Only a
      // person's choice: a mode that can't be told isn't one.
      const { mode, chosen } = this.choices.of(project.id);
      if (chosen && !mode) {
        whole = (await settleSwitchedOff(this.closedCtx(), project.id, true)) && whole;
      }
      if (whole) this.swept.add(project.id);
    }
  }

  /**
   * A pull request that left the open list (closed or merged) with work still owed: the tick owns
   * its retry. A finding still owed its listing (a write refused at the run's end) is listed, as
   * no run can take it any more, and a report is sent once a PM can be told.
   */
  private async reportClosed(projectId: string, open: ReadonlySet<number>): Promise<void> {
    if (this.db.status().state !== "ok") return;
    const c = {
      ports: this.ports,
      outside: this.outside,
      db: this.db,
      tools: (id: string) => this.settings.project(id).outsideReviewers.names,
    };
    for (const number of this.outside.owedReports(projectId)) {
      if (open.has(number)) continue;
      const last = this.db.runs({ projectId, prNumber: number }).at(-1);
      if (!last || last.state === "running" || this.active.has(last.id)) continue;
      try {
        this.outside.list(owedListing(c, projectId, number, last.headSha));
        await reportLate(c, projectId, number, last);
      } catch (error) {
        this.ports.log(`verification: #${number}: late report: ${errorMessage(error)}`);
      }
    }
  }

  /** Call site 7: stage 0 before `create_pull_request` opens anything (`preflight.ts`). */
  preflight(sessionId: string, input: PreflightRequest): Promise<PreflightResult> {
    // Asked after every wait: a new record started meanwhile gets nothing of this preflight.
    const generation = this.generation;
    return runPreflight(
      {
        ports: this.ports,
        db: this.db,
        modeActive: (id) => this.modeActive(id),
        live: () => this.generation === generation && this.resetting === null,
      },
      sessionId,
      input,
    );
  }

  /**
   * A person's confirmation of the outside review tools that count (the settings route, this
   * computer only, with `confirm: true`); no MCP tool reaches it.
   */
  setOutsideReviewers(projectId: string, names: readonly string[]): void {
    const current = this.settings.project(projectId);
    const now = this.ports.now();
    this.settings.setProject(
      projectId,
      {
        ...current,
        outsideReviewers: { names: [...new Set(names)], confirmedAt: now.toISOString() },
      },
      now,
    );
  }

  /** A person confirms an outside tool's finding was addressed (this computer only). */
  confirmFinding(findingId: string): VerificationFinding {
    const f = this.db.findings().find((x) => x.id === findingId);
    if (f?.source !== "outside_review") {
      throw notFound("No outside review finding with that id", "verification_finding");
    }
    if (f.state === "addressed" || f.state === "dismissed") return f;
    return this.outside.confirm(f);
  }

  /**
   * Upstream's events: a pull request opened or moved, merged or closed. One of a project whose
   * work is kept on this computer sends them too; GitHub knows nothing about it.
   */
  onEvent(type: string, pr: { projectId: string; number: number } | undefined): void {
    if (!pr || !this.ports.github.isGithubProject(pr.projectId)) return;
    if (type === "pr.opened" || type === "pr.updated") void this.consider(pr.projectId, pr.number);
    const running = [...this.active.values()].filter(
      (a) => a.run.projectId === pr.projectId && a.run.prNumber === pr.number,
    );
    if (type === "pr.merged" || type === "pr.closed") {
      for (const a of running) void this.driver.step(a);
      // No run going: its item is resolved and the status its last run left pending is finished
      // here (a running one does it as it ends, `RunEnd.closed`).
      if (running.length === 0 && this.db.status().state === "ok") {
        void settleClosedPr(this.closedCtx(), pr.projectId, pr.number, type === "pr.merged").catch(
          (error: unknown) =>
            this.ports.log(`verification: #${pr.number}: settle: ${errorMessage(error)}`),
        );
      }
    }
    if (type === "pr.merged") {
      // Phase 4b: the project's verified pull requests are read again; one that now conflicts is
      // brought up to date.
      if (this.resetting === null) void this.keeper.afterMerge(pr.projectId, pr.number);
      void revertEscape(this.ports, this.db, this.recorder, pr.projectId, pr.number);
      // A run that had already ended (a person needed, a failure) isn't active: its merge is
      // recorded from the record instead.
      if (running.length === 0) {
        void this.mergedAfterEnd(pr.projectId, pr.number);
      }
    }
  }

  /** Mode on: verify this pull request's head when it qualifies and has no run yet. */
  async consider(projectId: string, number: number): Promise<void> {
    if (!this.modeActive(projectId) || this.db.status().state !== "ok") return;
    const key = `${projectId}:${number}`;
    // One look at a time per pull request: an event and the tick never both look.
    if (this.considering.has(key)) return;
    this.considering.add(key);
    try {
      const gh = this.ports.github;
      const listed = gh.openPrs(projectId).find((p) => p.number === number);
      const seen = this.considered.get(key);
      const now = this.ports.now().getTime();
      if (
        seen &&
        listed &&
        seen.head === listed.headSha &&
        (seen.kind === "run" || now - seen.at < RECHECK_MS)
      )
        return;
      const read = await gh.read(projectId, number);
      if (!read.headSha) return;
      const runs = this.db.runs({ projectId, prNumber: number });
      if (!this.admission.headOpen(projectId, number, read.headSha)) {
        this.considered.set(key, { head: read.headSha, kind: "run", at: now });
        return;
      }
      const project = this.project(projectId) as Project;
      const head = await gh.headChecks(projectId, read.headSha);
      const own = await ownershipOf(this.ports, project, read);
      const q = qualifies({
        pr: read,
        session: own.session,
        projectId,
        defaultBranch: gh.repo(projectId).defaultBranch,
        factoryItem: this.ports.factoryItem(projectId, number) !== null,
        sync: isSync(read, head),
        owned: own.owned,
      });
      if (!q.qualifies) {
        this.considered.set(key, { head: read.headSha, kind: q.kind, at: now });
        return;
      }
      const previous = runs.at(-1) ?? null;
      const retry = runs.some((r) => r.headSha === read.headSha);
      const result = await this.admission.admit(project, read, {
        trigger: retry ? "retry" : previous ? "push" : "mode",
        requestedBy: { kind: "mode" },
        previousRunId: previous?.id ?? null,
        outside: false,
        owner: own.session,
      });
      // Not admitted (the mode went off, the head moved): looked at again next time.
      if (result.kind !== "not_started") {
        this.considered.set(key, { head: read.headSha, kind: "run", at: now });
      }
    } catch (error) {
      this.considered.delete(key);
      this.ports.log(`verification: #${number}: ${errorMessage(error)}`);
    } finally {
      this.considering.delete(key);
    }
  }

  /** What the Verification page's reads and actions use (`page-actions.ts`). */
  pageCtx(): PageCtx {
    // Asked after every wait: a new record started meanwhile gets nothing of this context.
    const generation = this.generation;
    return {
      ports: this.ports,
      db: this.db,
      recorder: this.recorder,
      settings: this.settings,
      modeActive: (id) => this.modeActive(id),
      mode: (id) => this.mode(id),
      live: () => this.generation === generation && this.resetting === null,
      verified: (id) => this.verifiedFiles.verified(id),
      tracker: this.tracker,
    };
  }

  /**
   * Escapes from trusted authors' `regression` issues, in every GitHub project (each tick). One
   * pass at a time: a slow GitHub lookup never lets the next tick start a second one.
   */
  private async regressions(): Promise<void> {
    if (this.regressing || this.db.status().state !== "ok") return;
    this.regressing = true;
    try {
      this.intake();
      for (const project of this.ports.projects()) {
        if (!this.ports.github.isGithubProject(project.id)) continue;
        await regressionEscapes(this.pageCtx(), project, this.regressionAsked).catch(
          (error: unknown) => this.ports.log(`verification: regressions: ${errorMessage(error)}`),
        );
        // Phase 3b: fix-forward candidates from merges not looked at yet.
        await fixForwardCandidates(this.pageCtx(), project, this.fixForwardLooked).catch(
          (error: unknown) => this.ports.log(`verification: fix-forward: ${errorMessage(error)}`),
        );
      }
    } finally {
      this.regressing = false;
    }
  }

  /**
   * One pass of the factory intake (phase 3b, `intake.ts`): upstream's log after its cursor, into
   * the record with `origin: factory` and the process records. Never while a new record starts.
   */
  intake(): number {
    const source = this.ports.events;
    if (!source || this.resetting !== null || this.db.status().state !== "ok") return 0;
    try {
      return runIntake(this.db, source, (id) => this.settings.project(id).ciCauseNames);
    } catch (error) {
      this.ports.log(`verification: factory intake: ${errorMessage(error)}`);
      return 0;
    }
  }

  /** The outside review tools seen on the project's recent pull requests (the Confirm tools list). */
  seenTools(projectId: string): Promise<string[]> {
    return seenTools(this.ports, this.db, projectId);
  }

  /** `verify_pull_request` (`request.ts`): one full run on the current head, or the active one joined. */
  request(projectId: string, number: number, pmSessionId: string | null): Promise<RequestResult> {
    const project = this.project(projectId);
    if (!project) return Promise.resolve({ kind: "refused", text: "No such project." });
    const ctx = { ports: this.ports, db: this.db, admission: this.admission };
    return requestRun(ctx, project, number, pmSessionId);
  }

  /** Allow a pull request's size (`size-allowance.ts`); a run its size stopped starts again. */
  async allowLarge(
    projectId: string,
    input: Omit<AllowLargePullRequestInput, "projectId">,
    by: VerificationSizeAllowedBy,
  ): Promise<string> {
    const project = this.project(projectId);
    if (!project) throw notFound("No such project", "project_not_found");
    const generation = this.generation;
    const live = () => this.generation === generation && this.resetting === null;
    const text = await allowLarge({ ports: this.ports, db: this.db }, project, input, by, live);
    // Now rather than on the next pass; one that fails here is tried again there.
    void this.restarts
      .tick()
      .catch((error: unknown) => this.ports.log(`verification: ${errorMessage(error)}`));
    return text;
  }

  /** `get_verification`: the latest run, each check's current result, and its findings. */
  get(projectId: string, number: number) {
    const run = this.db.runs({ projectId, prNumber: number }).at(-1);
    if (!run) return { run: null, checks: [], findings: [], live: null };
    const a = this.active.get(run.id);
    return {
      // The record names the reviewer when the run ends; one chosen since it started is known here.
      run: a ? { ...run, reviewerUsed: a.run.reviewerUsed } : run,
      live: a ? { reviewerSession: a.reviewer?.sessionId ?? null, waiting: a.reviewerWait } : null,
      checks: latestPerCheck(this.db.checks({ runId: run.id })),
      findings: this.db.findings({ projectId, prNumber: number }).filter((f) => f.runId === run.id),
    };
  }

  /** Whether this session is an active run's reviewer (`verification_submit_review` is offered to it). */
  isReviewer(sessionId: string): boolean {
    const session = this.ports.sessions.get(sessionId);
    return !!session?.workKey.startsWith(REVIEW_WORK_KEY_PREFIX);
  }

  /** The reviewer's verdict: findings and lessons recorded at once, the run then steps on. */
  async submitReview(
    sessionId: string,
    sub: VerificationReviewSubmission,
  ): Promise<{ recorded: boolean; message: string }> {
    const session = this.ports.sessions.get(sessionId);
    const runId = session?.workKey.startsWith(REVIEW_WORK_KEY_PREFIX)
      ? session.workKey.slice(REVIEW_WORK_KEY_PREFIX.length)
      : null;
    const a = runId ? this.active.get(runId) : undefined;
    if (!a || a.ended || a.reviewer?.sessionId !== sessionId) {
      return {
        recorded: false,
        message: "This verification has ended or has another reviewer; your verdict wasn't used.",
      };
    }
    if (a.outside && !a.reviewer.briefSent) {
      return {
        recorded: false,
        message: "Your place isn't confirmed as a sandbox yet, so your verdict can't be used.",
      };
    }
    const { findings, lessons, ...verdict } = sub;
    a.verdict = ReviewVerdict.parse({
      ...verdict,
      summary: truncateReviewSummary(verdict.summary),
      lessons: [],
    });
    // Stored for the head it was asked about, so a later run may reuse it (phase 4). A reviewer
    // picked up after a restart has no recorded plan: whether it reviewed a delta isn't known, so
    // its verdict counts for this run only and is never stored for reuse.
    if (a.review) {
      recordReview(
        this.db,
        () => this.ports.now(),
        a.run,
        a.review,
        a.verdict,
        a.pr?.diffKey ?? null,
      );
    }
    this.recorder.findings(a.run, findings);
    // Our reviewer's only: an outside tool's text never reaches the fixer (`outsideLine`).
    a.findings = this.db
      .findings({ projectId: a.run.projectId, prNumber: a.run.prNumber })
      .filter((f) => f.runId === a.run.id && f.source === "reviewer");
    const generation = this.generation;
    const note = await keepLessons(
      this.ports,
      this.recorder,
      a,
      lessons,
      findings.flatMap((f) => (f.path ? [f.path] : [])),
      // Asked after GitHub's answers, right before the write: a new record started meanwhile.
      () => this.generation === generation,
    );
    void this.driver.step(a);
    return {
      recorded: true,
      message: `Verdict recorded for #${a.run.prNumber} at ${a.run.headSha.slice(0, 7)}.${note}`,
    };
  }
}
