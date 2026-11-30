import {
  type DashboardDaySource,
  type DashboardHistory,
  type DashboardHistoryDays,
  type DashboardMeasure,
  type DashboardSeries,
  INBOX_ANSWER_KINDS,
  type Project,
} from "@codeden/contracts";
import { localDay } from "../../services/factory/policy";
import type { DashboardDeps, HistoryEventRow } from "./deps";
import type { DashboardCounts, DashboardStore } from "./store";

/**
 * The trend (`docs/codeharden-dashboard.md`, "History and storage"). Open pull requests,
 * questions, approvals and inbox blockers are replayed from the event log, the end of each local
 * day kept; snapshots of the whole rollup are stored from the first time it is computed. A day
 * with a snapshot uses it, a day after the first event uses the replay, and anything else is a
 * gap: nothing is drawn that wasn't known.
 */

/** How often unchanged counts are stored again at most (changed counts or a new day: at once). */
export const SNAPSHOT_EVERY_MS = 15 * 60_000;
const BATCH = 5_000;
const MEASURES: readonly DashboardMeasure[] = ["openPrs", "blockers", "questions", "approvals"];

interface OpenInbox {
  projectId: string;
  measure: DashboardMeasure;
}

/**
 * Which measure an open inbox item counts towards, if any: the rollup's rule
 * (`inboxOnDashboard`), read from the event's fields. A `pr_review` counts as its pull request.
 */
export function inboxMeasure(
  row: Pick<HistoryEventRow, "inboxKind" | "inboxNotify" | "inboxPriority">,
): DashboardMeasure | null {
  const kind = row.inboxKind ?? "";
  if (kind === "question") return "questions";
  if (kind === "approval") return "approvals";
  if (kind === "pr_review") return null;
  if (kind === "run_failed")
    return row.inboxNotify === "failure" || row.inboxNotify === "needs_you" ? "blockers" : null;
  if (kind === "cleanup_failed" || (INBOX_ANSWER_KINDS as readonly string[]).includes(kind))
    return "blockers";
  const acts = row.inboxNotify === "needs_you" || row.inboxNotify === "failure";
  return row.inboxPriority === "high" && acts ? "blockers" : null;
}

/** Local days ending today, oldest first. */
export function lastDays(now: Date, days: number): string[] {
  const out: string[] = [];
  for (let i = days - 1; i >= 0; i--) {
    const d = new Date(now.getFullYear(), now.getMonth(), now.getDate() - i, 12);
    out.push(localDay(d));
  }
  return out;
}

export class DashboardTrend {
  private seq = 0;
  /** Open pull request numbers per project, from its first `github.synced` on. */
  private readonly prs = new Map<string, Set<number>>();
  private readonly inbox = new Map<string, OpenInbox>();
  private firstInboxDay: string | null = null;
  private readonly prSince = new Map<string, string>();
  /** The counts at the end of each day that had events, per project. */
  private readonly ends = new Map<string, Map<string, DashboardCounts>>();
  private day: string | null = null;
  private lastSnapshotAt: number | null = null;
  private lastSnapshotDay: string | null = null;
  private lastSnapshotKey: string | null = null;

  constructor(
    private readonly deps: DashboardDeps,
    private readonly store: DashboardStore,
  ) {}

  /**
   * Store a snapshot of the rollup's counts for today: at once when they changed or the day
   * did, and otherwise at most every `SNAPSHOT_EVERY_MS`, so today's point is never stale.
   */
  recordSnapshot(rows: Array<{ projectId: string; counts: DashboardCounts }>): boolean {
    const now = this.deps.now();
    const day = localDay(now);
    const key = JSON.stringify(rows);
    const recent =
      this.lastSnapshotAt !== null &&
      this.lastSnapshotDay === day &&
      this.lastSnapshotKey === key &&
      now.getTime() - this.lastSnapshotAt < SNAPSHOT_EVERY_MS;
    if (recent || rows.length === 0) return false;
    this.store.putSnapshots(day, now.toISOString(), rows);
    this.lastSnapshotAt = now.getTime();
    this.lastSnapshotDay = day;
    this.lastSnapshotKey = key;
    return true;
  }

  history(days: DashboardHistoryDays, projects: readonly Project[]): DashboardHistory {
    this.replay();
    const now = this.deps.now();
    const range = lastDays(now, days);
    const today = localDay(now);
    const snapshots = this.store.snapshots();
    const firstSnapshotDay = snapshots.reduce<string | null>(
      (min, s) => (min === null || s.day < min ? s.day : min),
      null,
    );
    const byKey = new Map(snapshots.map((s) => [`${s.projectId}\n${s.day}`, s]));
    const series: DashboardSeries[] = projects.map((project) => {
      const values = Object.fromEntries(
        MEASURES.map((m) => [m, [] as Array<number | null>]),
      ) as Record<DashboardMeasure, Array<number | null>>;
      const sources: DashboardDaySource[] = [];
      // Before the project was added nothing is known about it: gaps, never zeros.
      const born = localDay(new Date(project.createdAt));
      for (const day of range) {
        const snap = byKey.get(`${project.id}\n${day}`);
        const derived =
          snap || day < born
            ? null
            : day === today
              ? this.current(project)
              : this.endOf(day, project);
        for (const m of MEASURES) values[m].push(snap ? snap.counts[m] : (derived?.[m] ?? null));
        sources.push(
          snap
            ? "snapshot"
            : derived && MEASURES.some((m) => derived[m] !== null)
              ? "derived"
              : "none",
        );
      }
      return { projectId: project.id, values, sources };
    });
    return { days: range, series, firstSnapshotDay, generatedAt: now.toISOString() };
  }

  /** Replay events not seen yet. */
  private replay(): void {
    for (;;) {
      const rows = this.deps.historyEvents(this.seq, BATCH);
      for (const row of rows) this.apply(row);
      if (rows.length < BATCH) return;
    }
  }

  private apply(row: HistoryEventRow): void {
    this.seq = row.seq;
    // The log is in order; a clock that stepped back never reopens a closed day.
    const at = localDay(new Date(row.ts));
    const day = this.day !== null && at < this.day ? this.day : at;
    if (this.day !== null && day > this.day) this.closeDay(this.day);
    this.day = day;
    if (row.type === "github.synced" && row.syncedProjectId) {
      this.prs.set(row.syncedProjectId, new Set(row.syncedOpen ?? []));
      if (!this.prSince.has(row.syncedProjectId)) this.prSince.set(row.syncedProjectId, day);
      return;
    }
    if (row.type.startsWith("pr.") || row.type === "review.submitted") {
      const open = row.prProjectId ? this.prs.get(row.prProjectId) : undefined;
      if (!open || row.prNumber === null) return;
      if (row.prState === "open") open.add(row.prNumber);
      else open.delete(row.prNumber);
      return;
    }
    if (row.inboxId) {
      this.firstInboxDay ??= day;
      const measure = inboxMeasure(row);
      if (row.inboxStatus === "open" && measure && row.inboxProjectId) {
        this.inbox.set(row.inboxId, { projectId: row.inboxProjectId, measure });
      } else {
        this.inbox.delete(row.inboxId);
      }
    }
  }

  /** Keep every project's counts at the end of a day that had events. */
  private closeDay(day: string): void {
    const ends = new Map<string, DashboardCounts>();
    const ids = new Set([...this.prs.keys(), ...[...this.inbox.values()].map((i) => i.projectId)]);
    for (const id of ids) ends.set(id, this.countsOf(id, true));
    this.ends.set(day, ends);
  }

  private countsOf(projectId: string, githubKnown: boolean): DashboardCounts {
    const counts: DashboardCounts = { openPrs: 0, blockers: 0, questions: 0, approvals: 0 };
    counts.openPrs = githubKnown ? (this.prs.get(projectId)?.size ?? 0) : 0;
    for (const item of this.inbox.values())
      if (item.projectId === projectId) counts[item.measure]++;
    return counts;
  }

  /** What is known for a project at the end of a past day; null measures are unknown. */
  private endOf(day: string, project: Project): Record<DashboardMeasure, number | null> | null {
    const inboxKnown = this.firstInboxDay !== null && day >= this.firstInboxDay;
    const prSince = this.prSince.get(project.id);
    const prsKnown =
      project.kind === "local" ? inboxKnown : prSince !== undefined && day >= prSince;
    if (!inboxKnown && !prsKnown) return null;
    // The latest day with events at or before this one carries forward.
    let found: DashboardCounts | null = null;
    let foundDay = "";
    for (const [d, ends] of this.ends) {
      if (d <= day && d >= foundDay) {
        foundDay = d;
        found = ends.get(project.id) ?? { openPrs: 0, blockers: 0, questions: 0, approvals: 0 };
      }
    }
    if (this.day !== null && this.day <= day && foundDay < this.day) {
      found = this.countsOf(project.id, true);
    }
    const c = found ?? { openPrs: 0, blockers: 0, questions: 0, approvals: 0 };
    return {
      openPrs: prsKnown ? c.openPrs : null,
      blockers: inboxKnown ? c.blockers : null,
      questions: inboxKnown ? c.questions : null,
      approvals: inboxKnown ? c.approvals : null,
    };
  }

  private current(project: Project): Record<DashboardMeasure, number | null> | null {
    return this.endOf(localDay(this.deps.now()), project);
  }
}
