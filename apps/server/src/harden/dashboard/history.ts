import {
  type DashboardDaySource,
  type DashboardHistory,
  type DashboardHistoryDays,
  type DashboardMeasure,
  type DashboardSeries,
  type GithubIssue,
  type GithubPr,
  INBOX_ANSWER_KINDS,
  type InboxItem,
  type Project,
} from "@codeden/contracts";
import { localDay } from "../../services/factory/policy";
import type { DashboardDeps, HistoryEventRow } from "./deps";
import type { DashboardCounts, DashboardStore } from "./store";

/**
 * The trend (`docs/codeharden-dashboard.md`, "History and storage"). One definition per measure,
 * the same on every day: open pull requests that aren't drafts, open GitHub issues, inbox items
 * that block, open questions and open approvals. The event log can tell all of them, so past days
 * are replayed from it; a snapshot of the same counts is stored whenever the rollup is computed,
 * and a day with one uses it. A day with neither is a gap: nothing is drawn that wasn't known.
 * (The page's own Blockers figure also counts factory stops, held issues and sandbox rows; the
 * trend's doesn't, so a day never changes meaning with where its count came from.)
 */

/** How often unchanged counts are stored again at most (changed counts or a new day: at once). */
export const SNAPSHOT_EVERY_MS = 15 * 60_000;
/** Events replayed per step; the replay yields to other work between steps. */
export const REPLAY_BATCH = 2_000;
const MEASURES: readonly DashboardMeasure[] = [
  "openPrs",
  "issues",
  "blockers",
  "questions",
  "approvals",
];
type Counted = Exclude<DashboardMeasure, "issues" | "openPrs">;

interface OpenInbox {
  projectId: string;
  measure: Counted;
}

/**
 * Which measure an open inbox item counts towards, if any: the rollup's rule
 * (`inboxOnDashboard`), read from the event's fields. A `pr_review` counts as its pull request.
 */
export function inboxMeasure(
  row: Pick<HistoryEventRow, "inboxKind" | "inboxNotify" | "inboxPriority">,
): Counted | null {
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

/** Today's counts of one project, by the same definitions the replay uses. */
export function trendCounts(input: {
  prs: readonly GithubPr[];
  issues: readonly GithubIssue[];
  inbox: readonly InboxItem[];
}): DashboardCounts {
  const counts: DashboardCounts = {
    openPrs: input.prs.filter((p) => p.state === "open").length,
    issues: input.issues.filter((i) => i.state === "open").length,
    blockers: 0,
    questions: 0,
    approvals: 0,
  };
  for (const item of input.inbox) {
    if (item.status !== "open") continue;
    const m = inboxMeasure({
      inboxKind: item.kind,
      inboxNotify: item.notify,
      inboxPriority: item.priority,
    });
    if (m) counts[m]++;
  }
  return counts;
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

const yieldNow = () => new Promise<void>((resolve) => setImmediate(resolve));

export class DashboardTrend {
  private seq = 0;
  /** Open pull request numbers per project, from its first `github.synced` on. */
  private readonly prs = new Map<string, Set<number>>();
  /** Open issue numbers per project, from its first `github.synced` on. */
  private readonly issues = new Map<string, Set<number>>();
  private readonly inbox = new Map<string, OpenInbox>();
  private firstInboxDay: string | null = null;
  private readonly prSince = new Map<string, string>();
  private readonly issueSince = new Map<string, string>();
  /** The counts at the end of each day that had events, per project. */
  private readonly ends = new Map<string, Map<string, DashboardCounts>>();
  private day: string | null = null;
  private lastSnapshotAt: number | null = null;
  private lastSnapshotDay: string | null = null;
  private lastSnapshotKey: string | null = null;
  private replaying: Promise<void> | null = null;

  constructor(
    private readonly deps: DashboardDeps,
    private readonly store: DashboardStore,
  ) {}

  /**
   * Store a snapshot of today's counts: at once when they changed or the day did, and otherwise
   * at most every `SNAPSHOT_EVERY_MS`, so today's point is never stale.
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

  /**
   * Replay the events not seen yet, `REPLAY_BATCH` at a time, yielding between batches so a long
   * log never holds the server up. Concurrent callers share one replay. Started in the
   * background when the server starts, so the first trend request usually finds it done.
   */
  catchUp(): Promise<void> {
    if (this.replaying) return this.replaying;
    this.replaying = (async () => {
      try {
        for (;;) {
          const rows = this.deps.historyEvents(this.seq, REPLAY_BATCH);
          for (const row of rows) this.apply(row);
          if (rows.length < REPLAY_BATCH) return;
          await yieldNow();
        }
      } finally {
        this.replaying = null;
      }
    })();
    return this.replaying;
  }

  async history(
    days: DashboardHistoryDays,
    projects: readonly Project[],
  ): Promise<DashboardHistory> {
    await this.catchUp();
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
              ? this.endOf(today, project)
              : this.endOf(day, project);
        for (const m of MEASURES) {
          const fromSnap = snap ? (snap.counts[m] ?? null) : null;
          values[m].push(snap ? fromSnap : (derived?.[m] ?? null));
        }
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

  private apply(row: HistoryEventRow): void {
    this.seq = row.seq;
    // The log is in order; a clock that stepped back never reopens a closed day.
    const at = localDay(new Date(row.ts));
    const day = this.day !== null && at < this.day ? this.day : at;
    if (this.day !== null && day > this.day) this.closeDay(this.day);
    this.day = day;
    if (row.type === "github.synced" && row.syncedProjectId) {
      const id = row.syncedProjectId;
      this.prs.set(id, new Set(row.syncedOpen ?? []));
      if (!this.prSince.has(id)) this.prSince.set(id, day);
      if (row.syncedIssuesOpen) {
        this.issues.set(id, new Set(row.syncedIssuesOpen));
        if (!this.issueSince.has(id)) this.issueSince.set(id, day);
      }
      return;
    }
    if (row.type.startsWith("issue.")) {
      const open = row.issueProjectId ? this.issues.get(row.issueProjectId) : undefined;
      if (!open || row.issueNumber === null || row.issueNumber === undefined) return;
      if (row.issueState === "open") open.add(row.issueNumber);
      else open.delete(row.issueNumber);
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
    const ids = new Set([
      ...this.prs.keys(),
      ...this.issues.keys(),
      ...[...this.inbox.values()].map((i) => i.projectId),
    ]);
    for (const id of ids) ends.set(id, this.countsOf(id));
    this.ends.set(day, ends);
  }

  private countsOf(projectId: string): DashboardCounts {
    const counts: DashboardCounts = {
      openPrs: this.prs.get(projectId)?.size ?? 0,
      issues: this.issues.get(projectId)?.size ?? 0,
      blockers: 0,
      questions: 0,
      approvals: 0,
    };
    for (const item of this.inbox.values())
      if (item.projectId === projectId) counts[item.measure]++;
    return counts;
  }

  /** What is known for a project at the end of a day; null measures are unknown. */
  private endOf(day: string, project: Project): Record<DashboardMeasure, number | null> | null {
    const inboxKnown = this.firstInboxDay !== null && day >= this.firstInboxDay;
    const prSince = this.prSince.get(project.id);
    const issueSince = this.issueSince.get(project.id);
    const prsKnown =
      project.kind === "local" ? inboxKnown : prSince !== undefined && day >= prSince;
    const issuesKnown = project.kind !== "local" && issueSince !== undefined && day >= issueSince;
    if (!inboxKnown && !prsKnown && !issuesKnown) return null;
    // The latest day with events at or before this one carries forward.
    let found: DashboardCounts | null = null;
    let foundDay = "";
    for (const [d, ends] of this.ends) {
      if (d <= day && d >= foundDay) {
        foundDay = d;
        found = ends.get(project.id) ?? null;
      }
    }
    if (this.day !== null && this.day <= day && foundDay < this.day) {
      found = this.countsOf(project.id);
    }
    const c = found ?? { openPrs: 0, issues: 0, blockers: 0, questions: 0, approvals: 0 };
    return {
      openPrs: prsKnown ? c.openPrs : null,
      issues: issuesKnown ? (c.issues ?? 0) : null,
      blockers: inboxKnown ? c.blockers : null,
      questions: inboxKnown ? c.questions : null,
      approvals: inboxKnown ? c.approvals : null,
    };
  }
}
