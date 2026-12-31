import {
  DASHBOARD_LINE_ISSUES_MAX,
  DASHBOARD_NO_PROJECT,
  DASHBOARD_NO_PROJECT_NAME,
  type DashboardActionRequest,
  type DashboardActionResult,
  type DashboardCount,
  type DashboardHistory,
  type DashboardHistoryDays,
  type DashboardItem,
  type DashboardProjectLine,
  type DashboardProjectStats,
  type DashboardRefreshResult,
  type DashboardRollup,
  type DashboardSettings,
  dashboardStatsOf,
  type GithubIssue,
  redactSecrets,
  type Session,
} from "@codeden/contracts";
import { localDay } from "../../services/factory/policy";
import { trustedLogins } from "../../services/factory/trust";
import { runAction } from "./actions";
import { assess, briefInput, contentHash } from "./assessment";
import { Assessor, type AssessorOptions } from "./assessor";
import { type DashboardDeps, type DashboardFactoryView, EMPTY_FACTORY_VIEW } from "./deps";
import { type PrFacts, prFacts } from "./facts";
import { filesKey } from "./files";
import { DashboardTrend, trendCounts } from "./history";
import { otherShape, prShape } from "./items";
import type { HoldState } from "./merge-rule";
import {
  isSyncDecisionQuestion,
  namesPullRequest,
  type QuestionInfo,
  questionOf,
} from "./questions";
import { forRemote, holdReader, offerLine } from "./rollup-parts";
import { collectDrafts, type Draft } from "./sources";
import { DashboardStore } from "./store";

const PRIORITY: Record<DashboardItem["priority"], number> = { high: 0, normal: 1, low: 2 };

/** What a line belongs to: a project, or the line for work without one. */
interface Owner {
  id: string;
  name: string;
  /** A hardened fork's checkout, where the sync rule reports on pull requests into its working branch. */
  hardenedFork?: boolean;
}
const RUNNING = new Set(["created", "queued", "starting", "running"]);

/** The Dashboard (`docs/codeharden-dashboard.md`): the rollup, its count, the trend and the actions. */
export class DashboardService {
  readonly store: DashboardStore;
  readonly assessor: Assessor;
  readonly trend: DashboardTrend;
  /** Actions on their way, by the whole request and device kind (`act`). */
  private readonly inFlight = new Map<string, Promise<DashboardActionResult>>();

  constructor(
    private readonly deps: DashboardDeps,
    opts: AssessorOptions = {},
  ) {
    this.store = new DashboardStore(deps.file, deps.log);
    this.assessor = new Assessor(deps, this.store, opts);
    this.trend = new DashboardTrend(deps, this.store);
  }

  /**
   * Everything that waits on a person, across projects. `assess: false` starts no background
   * work; `remote` (another device) leaves out the actions that are this computer's only and
   * says so on the row.
   */
  async rollup(opts: { assess?: boolean; remote?: boolean } = {}): Promise<DashboardRollup> {
    const assessNow = opts.assess !== false;
    // The waits come first, so every read below is of the same moment.
    let sandboxesFailed = false;
    const [viewer, sandboxes] = await Promise.all([
      this.deps.viewerLogin().catch(() => null),
      // Asked inside a promise, so even a reader that throws at once only loses these rows.
      Promise.resolve()
        .then(() => this.deps.sandboxes())
        .catch((error: unknown) => {
          this.deps.log(`sandboxes' records unavailable: ${(error as Error).message}`);
          sandboxesFailed = true;
          return null;
        }),
    ]);
    const projects = this.deps.projects().filter((p) => p.archivedAt === null);
    const byId = new Map(projects.map((p) => [p.id, p]));
    const factory = new Map<string, DashboardFactoryView>();
    for (const p of projects) {
      try {
        factory.set(p.id, this.deps.factory(p.id));
      } catch (error) {
        // Shown without its factory state; the trend doesn't depend on it.
        this.deps.log(`factory state of ${p.name} unavailable: ${(error as Error).message}`);
        factory.set(p.id, EMPTY_FACTORY_VIEW);
      }
    }
    const issues = new Map(projects.map((p) => [p.id, this.deps.openIssues(p.id)]));
    const held = holdReader(sandboxes, sandboxesFailed);
    const drafts = collectDrafts({ deps: this.deps, projects: byId, factory, sandboxes });
    const questions = new Map(drafts.map((d) => [d.key, this.questionFor(d)]));
    const owners = new Map<string, Owner>(
      projects.map((p) => [
        p.id,
        { id: p.id, name: p.name, hardenedFork: this.hardenedFork(p.id) },
      ]),
    );
    if (drafts.some((d) => d.projectId === DASHBOARD_NO_PROJECT)) {
      owners.set(DASHBOARD_NO_PROJECT, {
        id: DASHBOARD_NO_PROJECT,
        name: DASHBOARD_NO_PROJECT_NAME,
      });
    }
    const items: DashboardItem[] = [];
    for (const draft of drafts) {
      const owner = owners.get(draft.projectId);
      if (!owner) continue;
      const view = factory.get(owner.id) ?? EMPTY_FACTORY_VIEW;
      const item = this.finish(draft, owner, view, viewer, questions, drafts, assessNow, held);
      if (item) items.push(opts.remote ? forRemote(item) : item);
    }
    items.sort(
      (a, b) =>
        Number(b.needsYou) - Number(a.needsYou) ||
        PRIORITY[a.priority] - PRIORITY[b.priority] ||
        (a.updatedAt < b.updatedAt ? 1 : a.updatedAt > b.updatedAt ? -1 : 0),
    );
    const active = this.deps.activeSessions();
    const lines = [...owners.values()].map((p) =>
      this.line(p, items, active, issues.get(p.id) ?? []),
    );
    // Today's point, by the trend's own definitions (`trendCounts`): what the event log can tell
    // too, so a snapshot day and a derived day mean the same.
    const inbox = this.deps.openInbox();
    this.trend.recordSnapshot(
      projects.map((p) => ({
        projectId: p.id,
        counts: trendCounts({
          prs: this.deps.openPrs(p.id),
          issues: issues.get(p.id) ?? [],
          inbox: inbox.filter((i) => i.projectId === p.id),
        }),
      })),
    );
    const settings = this.store.settings();
    return {
      generatedAt: this.deps.now().toISOString(),
      projects: lines,
      items,
      summaries: {
        enabled: settings.summaries.enabled,
        usedToday: this.store.usedOn(localDay(this.deps.now())),
        dailyCap: settings.summaries.dailyCap,
        model: this.assessor.modelStatus(),
      },
      storage: this.store.status(),
      // Development only: the page may offer its demo data (never in a normal install).
      ...(this.deps.fakeProvider() ? { devPreview: true as const } : {}),
    };
  }

  async count(): Promise<DashboardCount> {
    const { items } = await this.rollup({ assess: false });
    return { needsYou: items.filter((i) => i.needsYou).length, total: items.length };
  }

  /** The trend. Today's point is refreshed from the live rollup first, so it is never stale. */
  async history(days: DashboardHistoryDays): Promise<DashboardHistory> {
    await this.rollup({ assess: false });
    return await this.trend.history(
      days,
      this.deps.projects().filter((p) => p.archivedAt === null),
    );
  }

  /**
   * Carry out one action. The same action on the same item while one is on its way isn't run a
   * second time: it gets the first one's answer (a second click after a merge never shows an
   * error for a merge that went through).
   */
  async act(req: DashboardActionRequest, remote: boolean): Promise<DashboardActionResult> {
    // Identical whatever order the acknowledgements were listed in.
    const key = JSON.stringify([
      { ...req, ...(req.acknowledged ? { acknowledged: [...req.acknowledged].sort() } : {}) },
      remote,
    ]);
    const running = this.inFlight.get(key);
    if (running) return running;
    const run = (async () => {
      const { items } = await this.rollup({ assess: false });
      return runAction(
        this.deps.act,
        items.find((i) => i.id === req.itemId),
        req,
        remote,
      );
    })();
    this.inFlight.set(key, run);
    try {
      return await run;
    } finally {
      this.inFlight.delete(key);
    }
  }

  /** Write a brief again: one item's, or every item's. */
  refresh(itemId?: string): DashboardRefreshResult {
    // A brief already being written for it is from before the Refresh: it isn't kept.
    this.assessor.supersede(itemId);
    return { forgotten: this.store.forget(itemId) };
  }

  settings(): DashboardSettings {
    return this.store.settings();
  }

  /** Save the settings; throws when they couldn't be saved, so the page never shows a false yes. */
  setSettings(settings: DashboardSettings): DashboardSettings {
    const saved = this.store.setSettings(settings);
    if (!saved.summaries.enabled) this.assessor.clearBriefs();
    return saved;
  }

  /**
   * Whether the sync rule reports on a project's pull requests. When that can't be told (logged),
   * it is taken to: a missing status then blocks Merge instead of being waved through.
   */
  private hardenedFork(projectId: string): boolean {
    try {
      return this.deps.hardenedFork(projectId);
    } catch (error) {
      this.deps.log(`sync rule of ${projectId} unknown: ${(error as Error).message}`);
      return true;
    }
  }

  private questionFor(draft: Draft): QuestionInfo {
    const inbox = draft.inbox;
    const asks = inbox?.kind === "question" || inbox?.kind === "approval";
    if (!asks || !inbox?.sessionId || !inbox.itemId) {
      return { question: null, recommendation: null, approval: null };
    }
    const item = this.deps.transcriptItem(inbox.sessionId, inbox.itemId);
    return questionOf(draft, item, this.deps.session(inbox.sessionId));
  }

  private finish(
    from: Draft,
    project: Owner,
    view: DashboardFactoryView,
    viewer: string | null,
    questions: Map<string, QuestionInfo>,
    drafts: Draft[],
    assessNow: boolean,
    holdOf: (sessionId: string | null) => HoldState,
  ): DashboardItem | null {
    const isPr = from.kind === "pull_request" || from.kind === "sync_pull_request";
    let draft = from;
    // Drafts are left out unless the inbox or the factory names them.
    if (isPr && draft.pr?.state === "draft" && !draft.inbox && !draft.factory) return null;
    let facts: PrFacts | null = null;
    const head = draft.pr?.headSha ?? null;
    const files =
      draft.pr && head ? this.store.files(filesKey(project.id, draft.pr.number, head)) : null;
    if (isPr && draft.pr) {
      if (head && !files && assessNow) {
        this.assessor.wantFiles({
          key: filesKey(project.id, draft.pr.number, head),
          projectId: project.id,
          number: draft.pr.number,
          head,
        });
      }
      facts = prFacts({
        pr: draft.pr,
        ciPassed: this.deps.ciPassed?.(draft.pr),
        files,
        factory: view,
        trusted: trustedLogins({ trustedAuthors: view.trustedAuthors }, viewer),
        hardenedFork: project.hardenedFork ?? false,
        now: this.deps.now(),
      });
      if (head && assessNow) {
        const job = {
          key: filesKey(project.id, draft.pr.number, head),
          projectId: project.id,
          number: draft.pr.number,
          head,
        };
        // Read, but its labels or sync status text couldn't be: asked again (it may be a sync).
        if (files && !facts.labelsRead) this.assessor.wantLabels(job);
        // GitHub works out mergeability when the pull request is asked for: ask again.
        if (draft.pr.mergeable === "unknown") this.assessor.wantMergeability(job);
      }
      // A label or the sync rule's own status can mark a sync on any branch: never a plain merge.
      if (facts.sync && draft.kind !== "sync_pull_request") {
        draft = { ...draft, kind: "sync_pull_request" };
      }
    }
    const { question, recommendation, approval } = questions.get(draft.key) ?? {
      question: null,
      recommendation: null,
      approval: null,
    };
    const number = draft.pr?.number ?? null;
    const syncQuestion =
      draft.kind === "sync_pull_request" && number !== null
        ? (drafts.find((d) => {
            const q = questions.get(d.key)?.question;
            return (
              d.projectId === draft.projectId &&
              d.kind === "question" &&
              q !== null &&
              q !== undefined &&
              isSyncDecisionQuestion(q.text) &&
              namesPullRequest(q.text, number)
            );
          })?.inbox?.id ?? null)
        : null;
    const shape = isPr
      ? prShape(
          draft,
          facts,
          number !== null && view.activePrs.has(number),
          syncQuestion,
          holdOf(draft.sessionId ?? draft.pr?.sessionId ?? null),
        )
      : otherShape(draft, question, recommendation, approval);
    const id = draft.key;
    const input = briefInput({
      draft,
      facts,
      files,
      question,
      project: project.name,
      need: shape.need,
      note: offerLine(shape),
    });
    const hash = contentHash(input, head);
    const stored = this.store.assessment(id);
    // A pull request's brief waits for its head's files, so it is written once, with them.
    const filesComing = isPr && draft.pr !== null && head !== null && files === null;
    if (assessNow && stored?.hash !== hash && !filesComing) {
      this.assessor.wantBrief({ itemId: id, hash, input });
    }
    return {
      id,
      kind: draft.kind,
      projectId: project.id,
      title: redactSecrets(draft.title).slice(0, 400),
      priority: shape.priority,
      needsYou: shape.needsYou,
      state: shape.state,
      need: shape.need ? redactSecrets(shape.need).slice(0, 200) : null,
      createdAt: draft.createdAt,
      updatedAt: draft.updatedAt,
      pr: facts?.shown ?? null,
      links: shape.links,
      actions: shape.actions,
      question: shape.question,
      recommendation: shape.recommendation,
      assessment: assess({
        draft,
        facts,
        stored,
        hash,
        project: project.name,
        need: shape.need,
        now: this.deps.now(),
      }),
      pending:
        this.assessor.pending(id, hash) ||
        (filesComing &&
          draft.pr !== null &&
          head !== null &&
          this.assessor.filesPending(filesKey(project.id, draft.pr.number, head))),
      note: shape.note ?? null,
      ...(shape.mergeAcknowledgements?.length
        ? { mergeAcknowledgements: shape.mergeAcknowledgements }
        : {}),
      // Its files are still to be read for this head: the row says so, not a stuck "on its way".
      ...(filesComing ? { filesReading: { lastReadAt: this.assessor.lastFilesRead() } } : {}),
      refs: {
        inboxItemId: draft.inbox?.id ?? null,
        factoryItemId: draft.factory?.itemId ?? null,
        sessionId: draft.sessionId,
        issueNumber: draft.issue?.number ?? draft.held?.issue.number ?? null,
        specVersion: draft.factory?.specVersion ?? null,
        sandbox: draft.sandbox,
      },
    };
  }

  private line(
    project: Owner,
    items: DashboardItem[],
    active: Session[],
    openIssues: readonly GithubIssue[],
  ): DashboardProjectLine {
    const own = (projectId: string | null) =>
      project.id === DASHBOARD_NO_PROJECT ? projectId === null : projectId === project.id;
    const open = openIssues.filter((i) => i.state === "open");
    const stats: DashboardProjectStats = {
      running: active.filter((s) => own(s.projectId) && RUNNING.has(s.status)).length,
      openPrs: 0,
      ready: 0,
      failing: 0,
      blockers: 0,
      questions: 0,
      approvals: 0,
      failures: 0,
      needsYou: 0,
      held: 0,
      issues: open.length,
    };
    for (const item of items) {
      if (item.projectId !== project.id) continue;
      for (const key of dashboardStatsOf(item)) stats[key]++;
    }
    const issues = [...open]
      .sort((a, b) => (a.updatedAt < b.updatedAt ? 1 : a.updatedAt > b.updatedAt ? -1 : 0))
      .slice(0, DASHBOARD_LINE_ISSUES_MAX)
      .map((i) => ({
        number: i.number,
        title: redactSecrets(i.title).slice(0, 400),
        url: i.url,
        updatedAt: i.updatedAt,
      }));
    return { projectId: project.id, name: project.name, stats, issues };
  }
}
