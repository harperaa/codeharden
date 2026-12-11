import type { DashboardItemKind, DashboardPriority, InboxItem } from "@codeden/contracts";
import { DASHBOARD_NO_PROJECT, inboxWaitsOnYou } from "@codeden/contracts";
import { blank, type DashboardSource, type Draft, type SourceInput } from "./draft";
import { isSyncPr } from "./facts";
import { holdKey, isHoldNotice, sandboxItems } from "./sources-sandboxes";

export {
  type DashboardSource,
  type Draft,
  draftBody,
  type SourceInput,
} from "./draft";
export { holdKey } from "./sources-sandboxes";

/**
 * The registry of item sources (`docs/codeharden-dashboard.md`, "Item model and sources"). Each
 * source turns what the app already knows into drafts; drafts with the same `key` are one item.
 * A new source is a new entry in `DASHBOARD_SOURCES`: the page reads kinds, states and actions
 * from the finished items and never which source they came from.
 */

export const prKey = (projectId: string, number: number) => `pr:${projectId}:${number}`;

/** Open pull requests of every project, from the projection (drafts only when named elsewhere). */
const pullRequests: DashboardSource = {
  id: "pull_requests",
  collect: ({ deps, projects }) =>
    [...projects.values()].flatMap((project) =>
      deps.openPrs(project.id).map((pr) => ({
        ...blank(
          prKey(project.id, pr.number),
          isSyncPr(pr) ? "sync_pull_request" : "pull_request",
          project.id,
          pr.title,
          pr.createdAt ?? pr.updatedAt,
        ),
        updatedAt: pr.updatedAt,
        pr,
        sessionId: pr.sessionId,
      })),
    ),
};

const INBOX_KINDS: Partial<Record<InboxItem["kind"], DashboardItemKind>> = {
  question: "question",
  approval: "approval",
  run_failed: "failed_run",
  spec_approval: "spec",
  setup_change: "setup_change",
  conflict: "conflict",
  triage: "triage",
  cleanup_failed: "blocker",
};

/** Whether an open inbox item belongs on the dashboard (notices nobody acts on stay out). */
export function inboxOnDashboard(item: InboxItem): boolean {
  if (item.kind === "pr_review") return item.pr !== null;
  if (item.kind === "run_failed") return item.notify === "failure" || item.notify === "needs_you";
  if (item.kind === "cleanup_failed") return true;
  return inboxWaitsOnYou(item);
}

/** Open inbox items that wait on a person; `pr_review` joins its pull request's item. */
const inbox: DashboardSource = {
  id: "inbox",
  collect: ({ deps, projects, sandboxes }) => {
    const held = new Set((sandboxes?.holds ?? []).map((h) => h.sessionId));
    return deps.openInbox().flatMap((raw) => {
      // An archived project's items stay out; items without a project (the orchestrator's) get
      // a line of their own, so an orchestrator waiting on an answer is never "all clear".
      if (raw.projectId && !projects.has(raw.projectId)) return [];
      if (!inboxOnDashboard(raw)) return [];
      const item = { ...raw, projectId: raw.projectId ?? DASHBOARD_NO_PROJECT };
      const base = {
        inbox: item,
        issue: item.issue,
        sessionId: item.sessionId,
        priority: item.priority === "high" ? ("high" as const) : null,
      };
      if (item.kind === "pr_review" && item.pr) {
        return [
          {
            ...blank(
              prKey(item.projectId, item.pr.number),
              "pull_request",
              item.projectId,
              item.title,
              item.createdAt,
            ),
            ...base,
            updatedAt: item.updatedAt,
            prRef: { number: item.pr.number, url: item.pr.url },
          },
        ];
      }
      // A security notice joins its session's hold while the hold stands: one row, which stays
      // until the hold is lifted (dismissing the notice lifts nothing).
      if (isHoldNotice(item, held)) {
        return [
          {
            ...blank(
              holdKey(item.sessionId ?? ""),
              "security_hold",
              item.projectId,
              item.title,
              item.createdAt,
            ),
            ...base,
            updatedAt: item.updatedAt,
          },
        ];
      }
      // A spec joins its factory item's key, so the factory's need and the inbox item are one row.
      const specItem =
        item.kind === "spec_approval" ? item.id.replace(/^inbox:factory-spec:/, "") : null;
      const key =
        specItem && specItem !== item.id
          ? `factory:${item.projectId}:${specItem}`
          : `inbox:${item.id}`;
      return [
        {
          ...blank(
            key,
            INBOX_KINDS[item.kind] ?? "blocker",
            item.projectId,
            item.title,
            item.createdAt,
          ),
          ...base,
          updatedAt: item.updatedAt,
        },
      ];
    });
  },
};

/** The factory's "Needs you" (`factoryNeed`): a PR's need joins the PR; the rest are their own rows. */
const factoryNeeds: DashboardSource = {
  id: "factory_needs",
  collect: ({ factory }) =>
    [...factory.entries()].flatMap(([projectId, view]) =>
      view.needs.map((need) => {
        const onPr = need.prNumber !== null && (need.need === "merge" || need.need === "retry");
        const kind: DashboardItemKind = onPr
          ? "pull_request"
          : need.need === "approve_spec"
            ? "spec"
            : need.need === "answer"
              ? "blocker"
              : "factory_stopped";
        const key = onPr
          ? prKey(projectId, need.prNumber ?? 0)
          : `factory:${projectId}:${need.itemId}`;
        return {
          ...blank(key, kind, projectId, need.title, need.createdAt),
          updatedAt: need.updatedAt,
          factory: need,
          issue: need.issue,
          sessionId: need.sessionId,
        };
      }),
    ),
};

/** Issues held out of the factory with its hold label. */
const heldIssues: DashboardSource = {
  id: "held_issues",
  collect: ({ factory, deps }) =>
    [...factory.entries()].flatMap(([projectId, view]) =>
      view.held.map((h) => ({
        ...blank(
          `held:${projectId}:${h.issue.number}`,
          "held_issue",
          projectId,
          h.issue.title ?? `Issue #${h.issue.number}`,
          h.since ?? deps.now().toISOString(),
        ),
        priority: "low" as const,
        held: h,
        issue: { number: h.issue.number, url: h.issue.url, title: h.issue.title },
      })),
    ),
};

/** Every source, in the order their drafts are merged. */
export const DASHBOARD_SOURCES: readonly DashboardSource[] = [
  pullRequests,
  inbox,
  factoryNeeds,
  heldIssues,
  sandboxItems,
];

const KIND_RANK: Partial<Record<DashboardItemKind, number>> = {
  sync_pull_request: 2,
  pull_request: 1,
};
const PRIORITY_RANK: Record<DashboardPriority, number> = { low: 0, normal: 1, high: 2 };

/** Merge two drafts of one item: the richer field wins, times widen. */
export function mergeDrafts(a: Draft, b: Draft): Draft {
  const kind = (KIND_RANK[b.kind] ?? 0) > (KIND_RANK[a.kind] ?? 0) ? b.kind : a.kind;
  const priority =
    a.priority && b.priority
      ? PRIORITY_RANK[a.priority] >= PRIORITY_RANK[b.priority]
        ? a.priority
        : b.priority
      : (a.priority ?? b.priority);
  return {
    ...a,
    kind,
    title: a.pr?.title ?? b.pr?.title ?? a.title,
    priority,
    // ISO timestamps: the earlier and the later, compared as text.
    createdAt: [a.createdAt, b.createdAt].sort()[0] ?? a.createdAt,
    updatedAt: [a.updatedAt, b.updatedAt].sort()[1] ?? a.updatedAt,
    pr: a.pr ?? b.pr,
    prRef: a.prRef ?? b.prRef,
    inbox: a.inbox ?? b.inbox,
    factory: a.factory ?? b.factory,
    held: a.held ?? b.held,
    issue: a.issue ?? b.issue,
    sessionId: a.sessionId ?? b.sessionId,
    detail: a.detail ?? b.detail,
    sandbox: a.sandbox ?? b.sandbox,
  };
}

/** Run every source and merge drafts by key. */
export function collectDrafts(input: SourceInput, sources = DASHBOARD_SOURCES): Draft[] {
  const byKey = new Map<string, Draft>();
  for (const source of sources) {
    for (const draft of source.collect(input)) {
      const known = byKey.get(draft.key);
      byKey.set(draft.key, known ? mergeDrafts(known, draft) : draft);
    }
  }
  return [...byKey.values()];
}
