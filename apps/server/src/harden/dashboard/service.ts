import {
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
import { DashboardTrend } from "./history";
import { isSyncDecisionQuestion, otherShape, prShape, questionOf } from "./items";
import { collectDrafts, type Draft } from "./sources";
import { DashboardStore } from "./store";

const PRIORITY: Record<DashboardItem["priority"], number> = { high: 0, normal: 1, low: 2 };

/** What a line belongs to: a project, or the line for work without one. */
interface Owner {
  id: string;
  name: string;
}
const RUNNING = new Set(["created", "queued", "starting", "running"]);

/** The Dashboard (`docs/codeharden-dashboard.md`): the rollup, its count, the trend and the actions. */
export class DashboardService {
  readonly store: DashboardStore;
  readonly assessor: Assessor;
  readonly trend: DashboardTrend;

  constructor(
    private readonly deps: DashboardDeps,
    opts: AssessorOptions = {},
  ) {
    this.store = new DashboardStore(deps.file, deps.log);
    this.assessor = new Assessor(deps, this.store, opts);
    this.trend = new DashboardTrend(deps, this.store);
  }

  /** Everything that waits on a person, across projects. `assess: false` starts no background work. */
  async rollup(opts: { assess?: boolean } = {}): Promise<DashboardRollup> {
    const assessNow = opts.assess !== false;
    // The waits come first, so every read below is of the same moment.
    const [viewer, sandboxes] = await Promise.all([
      this.deps.viewerLogin().catch(() => null),
      // Asked inside a promise, so even a reader that throws at once only loses these rows.
      Promise.resolve()
        .then(() => this.deps.sandboxes())
        .catch((error: unknown) => {
          this.deps.log(`sandboxes' records unavailable: ${(error as Error).message}`);
          return null;
        }),
    ]);
    const projects = this.deps.projects().filter((p) => p.archivedAt === null);
    const byId = new Map(projects.map((p) => [p.id, p]));
    const factory = new Map<string, DashboardFactoryView>();
    /** Projects whose factory state couldn't be read: shown without it, never snapshotted. */
    const unread = new Set<string>();
    for (const p of projects) {
      try {
        factory.set(p.id, this.deps.factory(p.id));
      } catch (error) {
        this.deps.log(`factory state of ${p.name} unavailable: ${(error as Error).message}`);
        factory.set(p.id, EMPTY_FACTORY_VIEW);
        unread.add(p.id);
      }
    }
    const drafts = collectDrafts({ deps: this.deps, projects: byId, factory, sandboxes });
    const questions = new Map(drafts.map((d) => [d.key, this.questionFor(d)]));
    const owners = new Map<string, Owner>(projects.map((p) => [p.id, { id: p.id, name: p.name }]));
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
      const item = this.finish(draft, owner, view, viewer, questions, drafts, assessNow);
      if (item) items.push(item);
    }
    items.sort(
      (a, b) =>
        Number(b.needsYou) - Number(a.needsYou) ||
        PRIORITY[a.priority] - PRIORITY[b.priority] ||
        (a.updatedAt < b.updatedAt ? 1 : a.updatedAt > b.updatedAt ? -1 : 0),
    );
    const active = this.deps.activeSessions();
    const lines = [...owners.values()].map((p) => this.line(p, items, active));
    const today = localDay(this.deps.now());
    const earlier = new Map(
      this.store
        .snapshots()
        .filter((s) => s.day === today)
        .map((s) => [s.projectId, s.counts]),
    );
    this.trend.recordSnapshot(
      lines.flatMap((l) => {
        if (l.projectId === DASHBOARD_NO_PROJECT) return [];
        const counts = {
          openPrs: l.stats.openPrs,
          blockers: l.stats.blockers,
          questions: l.stats.questions,
          approvals: l.stats.approvals,
        };
        if (!unread.has(l.projectId)) return [{ projectId: l.projectId, counts }];
        // Factory state unread: blockers (factory stops and held issues among them) would be an
        // undercount, so they keep the day's last good figure; the rest are read fresh. Without
        // a snapshot today, nothing is written and the day comes from the log.
        const before = earlier.get(l.projectId);
        return before
          ? [{ projectId: l.projectId, counts: { ...counts, blockers: before.blockers } }]
          : [];
      }),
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
    };
  }

  async count(): Promise<DashboardCount> {
    const { items } = await this.rollup({ assess: false });
    return { needsYou: items.filter((i) => i.needsYou).length, total: items.length };
  }

  /** The trend. Today's point is refreshed from the live rollup first, so it is never stale. */
  async history(days: DashboardHistoryDays): Promise<DashboardHistory> {
    await this.rollup({ assess: false });
    return this.trend.history(
      days,
      this.deps.projects().filter((p) => p.archivedAt === null),
    );
  }

  async act(req: DashboardActionRequest, remote: boolean): Promise<DashboardActionResult> {
    const { items } = await this.rollup({ assess: false });
    return runAction(
      this.deps.act,
      items.find((i) => i.id === req.itemId),
      req,
      remote,
    );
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

  private questionFor(draft: Draft) {
    const inbox = draft.inbox;
    const asks = inbox?.kind === "question" || inbox?.kind === "approval";
    if (!asks || !inbox?.sessionId || !inbox.itemId) {
      return { question: null, recommendation: null };
    }
    const item = this.deps.transcriptItem(inbox.sessionId, inbox.itemId);
    return questionOf(draft, item, this.deps.session(inbox.sessionId));
  }

  private finish(
    draft: Draft,
    project: Owner,
    view: DashboardFactoryView,
    viewer: string | null,
    questions: Map<string, ReturnType<DashboardService["questionFor"]>>,
    drafts: Draft[],
    assessNow: boolean,
  ): DashboardItem | null {
    const isPr = draft.kind === "pull_request" || draft.kind === "sync_pull_request";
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
        files,
        factory: view,
        trusted: trustedLogins({ trustedAuthors: view.trustedAuthors }, viewer),
        now: this.deps.now(),
      });
    }
    const { question, recommendation } = questions.get(draft.key) ?? {
      question: null,
      recommendation: null,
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
              new RegExp(`#${number}\\b`).test(q.text)
            );
          })?.inbox?.id ?? null)
        : null;
    const shape = isPr
      ? prShape(draft, facts, number !== null && view.activePrs.has(number), syncQuestion)
      : otherShape(draft, question, recommendation);
    const id = draft.key;
    const input = briefInput({
      draft,
      facts,
      files,
      question,
      project: project.name,
      need: shape.need,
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

  private line(project: Owner, items: DashboardItem[], active: Session[]): DashboardProjectLine {
    const own = (projectId: string | null) =>
      project.id === DASHBOARD_NO_PROJECT ? projectId === null : projectId === project.id;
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
    };
    for (const item of items) {
      if (item.projectId !== project.id) continue;
      for (const key of dashboardStatsOf(item)) stats[key]++;
    }
    return { projectId: project.id, name: project.name, stats };
  }
}
