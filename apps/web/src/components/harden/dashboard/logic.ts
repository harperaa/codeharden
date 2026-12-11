import {
  type DashboardItem,
  type DashboardItemKind,
  type DashboardItemState,
  type DashboardProjectLine,
  dashboardStatsOf,
} from "@codeden/contracts";
import type { DashboardStatFilter, DashboardView, DashboardViewState } from "./view-state";

/**
 * The Dashboard page's pure parts: filtering, grouping and words. Unit-tested, so the page only
 * draws what these say.
 */

export const KIND_LABELS: Record<DashboardItemKind, string> = {
  pull_request: "Pull request",
  sync_pull_request: "Upstream sync",
  question: "Question",
  approval: "Approval",
  failed_run: "Failed run",
  factory_stopped: "Factory stopped",
  spec: "Spec",
  setup_change: "Setup change",
  conflict: "Start conflict",
  triage: "Triage",
  blocker: "Blocker",
  held_issue: "Held issue",
  security_hold: "Security hold",
  sandbox_must_stop: "Sandbox must stop",
  sandbox_kept: "Kept sandbox",
  sandbox_spending: "Sandbox spending",
  public_link: "Public link",
};

export const STATE_LABELS: Record<DashboardItemState, string> = {
  ready: "Ready",
  failing: "Failing",
  conflicts: "Conflicts",
  changes_requested: "Changes requested",
  review_required: "Needs review",
  checks_pending: "Checks running",
  in_progress: "In progress",
  draft: "Draft",
  waiting: "Waiting on you",
  failed: "Failed",
  held: "Held",
};

export const STAT_LABELS: Record<DashboardStatFilter | "running", string> = {
  running: "Running",
  openPrs: "PRs",
  ready: "Ready",
  failing: "Failing",
  blockers: "Blockers",
  held: "Held",
  issues: "Open issues",
  questions: "Questions",
  approvals: "Approvals",
  failures: "Failures",
  needsYou: "Needs you",
};

/** What a figure counts, where its name alone could be read two ways. */
export const STAT_HINTS: Partial<Record<DashboardStatFilter, string>> = {
  blockers:
    "Notices and rows that stop work and need you: failed runs, a stopped factory, setup changes, start conflicts, triage and other blocking notices, security holds, and sandboxes that must stop, are kept or are capped. Failing pull requests are under Failing. The trend's Inbox blockers counts only the inbox's blocking notices, by day.",
  held: "Issues held out of the factory and specs waiting for approval.",
};

/** A figure's word for exactly one. */
export const STAT_ONE: Record<DashboardStatFilter, string> = {
  openPrs: "PR",
  ready: "Ready",
  failing: "Failing",
  blockers: "Blocker",
  held: "Held",
  issues: "Open issue",
  questions: "Question",
  approvals: "Approval",
  failures: "Failure",
  needsYou: "Needs you",
};

/**
 * The figures a project line shows, in order. Blockers are only what waits on you; held issues
 * and specs are Held; Open issues lists the project's open GitHub issues.
 */
export const LINE_STATS: readonly DashboardStatFilter[] = [
  "openPrs",
  "ready",
  "failing",
  "blockers",
  "held",
  "questions",
  "approvals",
  "failures",
  "issues",
];

export const VIEW_LABELS: Record<DashboardView, string> = {
  project: "By project",
  all: "All",
  priority: "By priority",
  type: "By type",
  age: "By age",
};

/** Items that pass the page-wide filters (search, type, state, needs you only). */
export function filterItems(
  items: readonly DashboardItem[],
  f: Pick<DashboardViewState, "search" | "types" | "states" | "needsYouOnly">,
  projectName: (id: string) => string = () => "",
): DashboardItem[] {
  const words = f.search.trim().toLowerCase().split(/\s+/).filter(Boolean);
  return items.filter((item) => {
    if (f.needsYouOnly && !item.needsYou) return false;
    if (f.types.length && !f.types.includes(item.kind)) return false;
    if (f.states.length && !f.states.includes(item.state)) return false;
    if (!words.length) return true;
    const text = [
      item.title,
      item.need ?? "",
      projectName(item.projectId),
      item.pr ? `#${item.pr.number} ${item.pr.headBranch} ${item.pr.author ?? ""}` : "",
      KIND_LABELS[item.kind],
    ]
      .join(" ")
      .toLowerCase();
    return words.every((w) => text.includes(w));
  });
}

/**
 * A project's items, narrowed to the figure clicked on its line. "Open issues" lists issues, not
 * items, so it narrows the items to none (the line shows its issues instead).
 */
export function projectItems(
  items: readonly DashboardItem[],
  projectId: string,
  stat: DashboardStatFilter | null | undefined,
): DashboardItem[] {
  if (stat === "issues") return [];
  return items.filter(
    (i) => i.projectId === projectId && (!stat || dashboardStatsOf(i).includes(stat)),
  );
}

export interface ItemGroup {
  key: string;
  label: string;
  items: DashboardItem[];
}

const HOUR = 3_600_000;
const AGE_GROUPS: Array<{ key: string; label: string; max: number }> = [
  { key: "today", label: "Last 24 hours", max: 24 * HOUR },
  { key: "week", label: "This week", max: 7 * 24 * HOUR },
  { key: "month", label: "This month", max: 30 * 24 * HOUR },
  { key: "older", label: "Older", max: Number.POSITIVE_INFINITY },
];

/** The groups of the flat views ("All" is one group). By project is drawn by project lines. */
export function groupItems(
  items: readonly DashboardItem[],
  view: DashboardView,
  now: number,
): ItemGroup[] {
  if (view === "all" || view === "project")
    return [{ key: "all", label: "All items", items: [...items] }];
  if (view === "priority") {
    return (["high", "normal", "low"] as const)
      .map((p) => ({
        key: p,
        label: `${p[0]?.toUpperCase()}${p.slice(1)} priority`,
        items: items.filter((i) => i.priority === p),
      }))
      .filter((g) => g.items.length > 0);
  }
  if (view === "type") {
    return (Object.keys(KIND_LABELS) as DashboardItemKind[])
      .map((k) => ({ key: k, label: KIND_LABELS[k], items: items.filter((i) => i.kind === k) }))
      .filter((g) => g.items.length > 0);
  }
  const sorted = [...items].sort((a, b) => (a.createdAt < b.createdAt ? -1 : 1));
  let from = 0;
  return AGE_GROUPS.map((g) => {
    const group = sorted.filter((i) => {
      // A clock a little behind the server's never drops an item: negative ages count as 0.
      const age = Math.max(0, now - Date.parse(i.createdAt));
      return age >= from && age < g.max;
    });
    from = g.max;
    return { key: g.key, label: g.label, items: group };
  }).filter((g) => g.items.length > 0);
}

/** "5m", "3h", "2d", "6w". */
export function ageLabel(fromIso: string, now: number): string {
  const ms = Math.max(0, now - Date.parse(fromIso));
  const m = Math.floor(ms / 60_000);
  if (m < 60) return `${m}m`;
  const h = Math.floor(m / 60);
  if (h < 48) return `${h}h`;
  const d = Math.floor(h / 24);
  return d < 28 ? `${d}d` : `${Math.floor(d / 7)}w`;
}

/**
 * What a row whose changed files are still being read says: reads are spaced out, so it names
 * when the last one finished, which shows the queue is moving.
 */
export function readingLabel(lastReadAt: string | null, now: number): string {
  if (!lastReadAt) return "Reading changed files… the first read since the app started";
  const s = Math.max(0, Math.round((now - Date.parse(lastReadAt)) / 1000));
  return `Reading changed files… last read ${s < 60 ? `${s}s` : ageLabel(lastReadAt, now)} ago`;
}

/** Projects in their order, the ones with items needing you first. */
export function orderedLines(lines: readonly DashboardProjectLine[]): DashboardProjectLine[] {
  return [...lines].sort((a, b) => Number(b.stats.needsYou > 0) - Number(a.stats.needsYou > 0));
}

/** How many rows a group shows before "Show more". */
export const PAGE_ROWS = { project: 50, flat: 100 } as const;
