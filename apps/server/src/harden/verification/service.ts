import {
  type Project,
  ReviewVerdict,
  truncateReviewSummary,
  type VerificationModeView,
  type VerificationReviewSubmission,
  type VerificationRun,
  type VerificationStartNewResult,
} from "@codeden/contracts";
import { conflict, errorMessage } from "../../services/errors";
import { type ActiveRun, newActive, REVIEW_WORK_KEY_PREFIX } from "./active-run";
import { ciNamesFromMerged } from "./ci";
import { RunDriver } from "./driver";
import { isSync, keepLessons, ownershipOf, revertEscape } from "./facts";
import { startNewRecord } from "./lesson-import";
import type { PrRead, VerificationPorts } from "./ports";
import { VerificationRecordDb } from "./record-db";
import { Recorder } from "./recorder";
import { resumeRuns } from "./recovery";
import { changeClass, qualifies } from "./rules";
import { RunEnd } from "./run-end";
import { VerificationSettingsStore } from "./settings";

const FACTORY_MODES = new Set(["software_factory", "dark_factory"]);
const DRAFT_RECHECK_MS = 10 * 60_000;
/** Why the mode is off and can't be turned on: the switch's tooltip and the 409's message. */
const NOT_A_FACTORY =
  "Verification mode works only while the project is a software or dark factory.";

/** What `verify_pull_request` did. */
export type RequestResult =
  | { kind: "started" | "joined"; runId: string; text: string }
  | { kind: "factory" | "refused"; text: string };

/**
 * Verification mode and the on-request path (`docs/codeharden-verification-design.md` §3.1,
 * phase 2a): which pull requests are verified, one full run per head, the reviewer's verdict,
 * and the mode the PM strip's switch sets. The record is `<home>/harden-verification.db`; a
 * record that can't be used starts no run and turns no status green.
 */
export class VerificationService {
  readonly db: VerificationRecordDb;
  readonly settings: VerificationSettingsStore;
  private readonly recorder: Recorder;
  private readonly end: RunEnd;
  private readonly driver: RunDriver;
  private readonly active = new Map<string, ActiveRun>();
  /** Pull requests looked at for the mode, by `<project>:<number>`: the head, and why not. */
  private readonly considered = new Map<
    string,
    { head: string | null; kind: string; at: number }
  >();
  private readonly considering = new Set<string>();

  constructor(
    private readonly ports: VerificationPorts,
    home: string,
  ) {
    this.db = new VerificationRecordDb({ home, log: ports.log });
    this.settings = new VerificationSettingsStore(home);
    this.recorder = new Recorder(this.db, ports.now);
    this.end = new RunEnd(
      ports,
      this.recorder,
      this.db,
      (a) => this.active.delete(a.run.id),
      (id) => this.modeActive(id),
    );
    this.driver = new RunDriver(
      ports,
      this.recorder,
      this.end,
      (projectId, number) => void this.consider(projectId, number),
    );
  }

  private project(projectId: string): Project | null {
    return this.ports.projects().find((p) => p.id === projectId) ?? null;
  }

  /** On, and the project is a software or dark factory. */
  modeActive(projectId: string): boolean {
    return this.isFactory(projectId) && this.settings.project(projectId).mode;
  }

  private isFactory(projectId: string): boolean {
    const project = this.project(projectId);
    return !!project && FACTORY_MODES.has(project.autonomyMode);
  }

  modeView(projectId: string): VerificationModeView {
    const mode = this.settings.project(projectId).mode;
    const factory = this.isFactory(projectId);
    const status = this.db.status();
    return {
      projectId,
      mode,
      active: mode && factory && status.state === "ok",
      blocked: factory ? null : NOT_A_FACTORY,
      record: status.reason,
    };
  }

  /**
   * A person's switch (the settings route, this computer only); no MCP tool reaches it. Turning
   * it on needs a software or dark factory; turning it off is always allowed, so a setting stored
   * on before the project left factory mode can still be cleared.
   */
  setMode(projectId: string, mode: boolean): VerificationModeView {
    if (mode && !this.isFactory(projectId))
      throw conflict(NOT_A_FACTORY, "verification_not_factory");
    const current = this.settings.project(projectId);
    if (current.mode !== mode) {
      this.settings.setProject(projectId, { ...current, mode }, this.ports.now());
      try {
        this.db.append({
          projectId,
          at: this.ports.now().toISOString(),
          kind: "mode.changed",
          payload: { mode, by: "person" },
        });
      } catch (error) {
        this.ports.log(`verification: record the mode change: ${errorMessage(error)}`);
      }
    }
    return this.modeView(projectId);
  }

  /**
   * Start a new record (a person's action, this computer only): runs in flight are let go (their
   * sessions stopped), the old file is set aside and its lessons carried over.
   */
  async startNew(): Promise<VerificationStartNewResult> {
    const sessions = [...this.active.values()].flatMap((a) =>
      a.reviewer ? [a.reviewer.sessionId] : [],
    );
    this.active.clear();
    for (const id of sessions) await this.ports.sessions.stop(id).catch(() => undefined);
    return startNewRecord(this.db, this.ports.now());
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

  /** One pass: every active run takes a step, and mode projects' open pull requests are looked at. */
  async tick(): Promise<void> {
    await Promise.all([...this.active.values()].map((a) => this.driver.step(a)));
    for (const project of this.ports.projects()) {
      if (!this.modeActive(project.id) || !this.ports.github.isGithubProject(project.id)) continue;
      for (const pr of this.ports.github.openPrs(project.id))
        await this.consider(project.id, pr.number);
    }
  }

  /** Upstream's events: a pull request opened or moved, merged or closed. */
  onEvent(type: string, pr: { projectId: string; number: number } | undefined): void {
    if (!pr) return;
    if (type === "pr.opened" || type === "pr.updated") void this.consider(pr.projectId, pr.number);
    if (type === "pr.merged" || type === "pr.closed") {
      for (const a of this.active.values()) {
        if (a.run.projectId === pr.projectId && a.run.prNumber === pr.number)
          void this.driver.step(a);
      }
    }
    if (type === "pr.merged") {
      void revertEscape(this.ports, this.db, this.recorder, pr.projectId, pr.number);
    }
  }

  /** Mode on: verify this pull request's head when it qualifies and has no run yet. */
  async consider(projectId: string, number: number): Promise<void> {
    if (!this.modeActive(projectId) || this.db.status().state !== "ok") return;
    const key = `${projectId}:${number}`;
    // One look at a time per pull request: an event and the tick never both start a run.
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
        (seen.kind !== "draft" || now - seen.at < DRAFT_RECHECK_MS)
      )
        return;
      const read = await gh.read(projectId, number);
      if (!read.headSha) return;
      const runs = this.db.runs({ projectId, prNumber: number });
      if (runs.some((r) => r.headSha === read.headSha)) {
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
      this.considered.set(key, { head: read.headSha, kind: q.qualifies ? "run" : q.kind, at: now });
      if (!q.qualifies) return;
      const previous = runs.at(-1) ?? null;
      await this.startRun(project, read, {
        trigger: previous ? "push" : "mode",
        requestedBy: { kind: "mode" },
        previousRunId: previous?.id ?? null,
        outside: false,
        owner: own.session,
        ownerAtHead: own.atHead,
        pmSessionId: null,
      });
    } catch (error) {
      this.considered.delete(key);
      this.ports.log(`verification: #${number}: ${errorMessage(error)}`);
    } finally {
      this.considering.delete(key);
    }
  }

  /** `verify_pull_request`: one full run on the current head, or the active one joined. */
  async request(
    projectId: string,
    number: number,
    pmSessionId: string | null,
  ): Promise<RequestResult> {
    const gh = this.ports.github;
    if (!gh.isGithubProject(projectId))
      return {
        kind: "refused",
        text: "This project isn't on GitHub, so there is no pull request to verify.",
      };
    const status = this.db.status();
    if (status.state !== "ok")
      return { kind: "refused", text: `Verification can't run: ${status.reason}` };
    const read = await gh.read(projectId, number);
    if (read.state !== "open")
      return {
        kind: "refused",
        text: `#${number} is ${read.state}: only an open pull request is verified.`,
      };
    if (!read.headSha) return { kind: "refused", text: `#${number} has no head commit yet.` };
    const head = await gh.headChecks(projectId, read.headSha);
    if (isSync(read, head)) {
      return {
        kind: "refused",
        text: `#${number} is an upstream sync: it keeps its own path (the 48-hour quarantine, two reviews and the owner's decision) and is never verified here.`,
      };
    }
    const item = this.ports.factoryItem(projectId, number);
    if (item) {
      const lines = item.checks.map(
        (c) => `- ${c.name}: ${c.state}${c.detail ? `, ${c.detail.slice(0, 200)}` : ""}`,
      );
      return {
        kind: "factory",
        text: [
          `#${number} is the factory's "${item.title}" (stage ${item.stage}); the factory checks it. Its checks now:`,
          ...lines,
        ].join("\n"),
      };
    }
    const joined = [...this.active.values()].find(
      (a) =>
        a.run.projectId === projectId &&
        a.run.prNumber === number &&
        a.run.headSha === read.headSha,
    );
    if (joined)
      return {
        kind: "joined",
        runId: joined.run.id,
        text: `A verification of #${number} at ${read.headSha.slice(0, 7)} is already running (run ${joined.run.id}); its result comes to you when it ends.`,
      };
    const project = this.project(projectId) as Project;
    const own = await ownershipOf(this.ports, project, read);
    const previous = this.db.runs({ projectId, prNumber: number }).at(-1) ?? null;
    const run = await this.startRun(project, read, {
      trigger: "request",
      requestedBy: { kind: "pm", ...(pmSessionId ? { sessionId: pmSessionId } : {}) },
      previousRunId: previous?.id ?? null,
      outside: !own.owned,
      owner: own.owned ? own.session : null,
      ownerAtHead: own.atHead,
      pmSessionId,
    });
    const outside = own.owned
      ? ""
      : ` It is an outside pull request (${own.why}): its reviewer only reads, in a sandbox, and its audit is skipped.`;
    return {
      kind: "started",
      runId: run.id,
      text: `Verifying #${number} at ${read.headSha.slice(0, 7)} once (run ${run.id}); the result comes to you as one message.${outside}`,
    };
  }

  /** `get_verification`: the latest run's checks and findings. */
  get(projectId: string, number: number) {
    const run = this.db.runs({ projectId, prNumber: number }).at(-1);
    if (!run) return { run: null, checks: [], findings: [] };
    return {
      run,
      checks: this.db.checks({ runId: run.id }),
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
    if (!a || a.reviewer?.sessionId !== sessionId) {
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
    this.recorder.findings(a.run, findings);
    a.findings = this.db
      .findings({ projectId: a.run.projectId, prNumber: a.run.prNumber })
      .filter((f) => f.runId === a.run.id);
    const note = await keepLessons(
      this.ports,
      this.recorder,
      a,
      lessons,
      findings.flatMap((f) => (f.path ? [f.path] : [])),
    );
    void this.driver.step(a);
    return {
      recorded: true,
      message: `Verdict recorded for #${a.run.prNumber} at ${a.run.headSha.slice(0, 7)}.${note}`,
    };
  }

  private async startRun(
    project: Project,
    read: PrRead,
    o: Pick<VerificationRun, "trigger" | "requestedBy" | "previousRunId"> &
      Pick<ActiveRun, "outside" | "owner" | "ownerAtHead" | "pmSessionId">,
  ): Promise<VerificationRun> {
    const gh = this.ports.github;
    await this.fillCiChecks(project.id);
    const settings = this.settings.project(project.id);
    const pr = await gh.details(project.id, read.number);
    const choice = this.ports.sessions.reviewer(project.id, {
      provider: o.owner?.provider ?? null,
      model: o.owner?.model ?? null,
    });
    // One active run per pull request: a run on an older head is superseded first.
    for (const old of [...this.active.values()].filter(
      (a) => a.run.projectId === project.id && a.run.prNumber === read.number,
    )) {
      await this.end.finish(old, "superseded", "a new head was pushed", []);
    }
    const run = this.recorder.startRun({
      projectId: project.id,
      origin: "verification",
      prNumber: read.number,
      headSha: read.headSha as string,
      diffKey: pr.diffKey ?? null,
      trigger: o.trigger,
      requestedBy: o.requestedBy,
      prSession: { sessionId: o.owner?.id ?? null, startedBy: o.owner?.startedBy.kind ?? null },
      full: true,
      previousRunId: o.previousRunId,
      changeClass: changeClass(pr, pr.addedFiles, {
        protectedGlobs: project.factoryLimits.protectedPaths,
        smallChangeLines: settings.smallChangeLines,
      }),
      // Recorded at once, so a restart before the reviewer starts still knows it.
      outside: o.outside,
      // Today's reviewer for every class (the per-class setting is phase 4).
      reviewerUsed:
        "wait" in choice ? null : { provider: choice.provider, model: choice.model, effort: null },
    });
    const a = newActive(run, project, settings, { ...o, nowMs: this.ports.now().getTime() });
    a.pr = pr;
    this.active.set(run.id, a);
    await this.end.post(project.id, run.headSha, "pending", "Verification running");
    void this.driver.step(a);
    return run;
  }

  /** Fill the CI check names once from recently merged pull requests (§3.2). */
  private async fillCiChecks(projectId: string): Promise<void> {
    const current = this.settings.project(projectId);
    if (current.ciChecks !== null) return;
    const names = ciNamesFromMerged(
      await this.ports.github.mergedHeads(projectId, 5).catch(() => []),
    );
    if (names.length === 0) return;
    this.settings.setProject(
      projectId,
      { ...current, ciChecks: { names, source: "merged_prs", confirmedAt: null } },
      this.ports.now(),
    );
  }
}
