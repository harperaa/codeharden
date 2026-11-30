import type {
  DashboardItemKind,
  DashboardPriority,
  FactoryHeldIssue,
  GitHubIssueRef,
  GithubPr,
  HardenSecurityHold,
  InboxItem,
  Project,
} from "@codeden/contracts";
import {
  DASHBOARD_NO_PROJECT,
  HARDEN_SECURITY_HOLD_TEXT,
  inboxWaitsOnYou,
} from "@codeden/contracts";
import { HARDEN_REF_NOTICE_KEY } from "../sandboxes/injection/ref-notices";
import type {
  DashboardDeps,
  DashboardFactoryView,
  DashboardSandboxView,
  FactoryNeedRecord,
} from "./deps";
import { isSyncPr } from "./facts";
import { SANDBOX_RECORDS_KEY } from "./items";

/**
 * The registry of item sources (`docs/codeharden-dashboard.md`, "Item model and sources"). Each
 * source turns what the app already knows into drafts; drafts with the same `key` are one item.
 * A new source is a new entry in `DASHBOARD_SOURCES`: the page reads kinds, states and actions
 * from the finished items and never which source they came from.
 */

export interface Draft {
  key: string;
  kind: DashboardItemKind;
  projectId: string;
  title: string;
  /** Set by sources that know it; otherwise derived when the item is finished. */
  priority: DashboardPriority | null;
  createdAt: string;
  updatedAt: string;
  pr: GithubPr | null;
  /** A pull request known only by its reference (not in the projection yet). */
  prRef: { number: number; url: string } | null;
  inbox: InboxItem | null;
  factory: FactoryNeedRecord | null;
  held: FactoryHeldIssue | null;
  issue: GitHubIssueRef | null;
  sessionId: string | null;
  /** What a source read about it in its own words (a sandbox's finding); data for the brief. */
  detail: string | null;
}

export interface SourceInput {
  deps: DashboardDeps;
  projects: ReadonlyMap<string, Project>;
  factory: ReadonlyMap<string, DashboardFactoryView>;
  /** The sandboxes' holds and failed stops, read once per rollup; null without sandboxes. */
  sandboxes: DashboardSandboxView | null;
}

/** The text an item's brief describes: the inbox's, the factory's, the hold's or the source's. */
export function draftBody(d: Draft): string | null {
  return d.inbox?.body ?? d.factory?.reason ?? d.held?.reason ?? d.detail ?? null;
}

export interface DashboardSource {
  id: string;
  collect(input: SourceInput): Draft[];
}

const blank = (
  key: string,
  kind: DashboardItemKind,
  projectId: string,
  title: string,
  at: string,
): Draft => ({
  key,
  kind,
  projectId,
  title,
  priority: null,
  createdAt: at,
  updatedAt: at,
  pr: null,
  prRef: null,
  inbox: null,
  factory: null,
  held: null,
  issue: null,
  sessionId: null,
  detail: null,
});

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

export const holdKey = (sessionId: string) => `sandbox-hold:${sessionId}`;

/** A security notice (`RefNotices`) about a session that is held now. */
function isHoldNotice(item: InboxItem, held: ReadonlySet<string>): boolean {
  const sid = item.sessionId;
  return (
    sid !== null && held.has(sid) && item.id.startsWith(`inbox:${sid}:${HARDEN_REF_NOTICE_KEY}:`)
  );
}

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

/** What a hold found and stopped, in the app's own words (ref names stay out of the title). */
function holdDetail(hold: HardenSecurityHold): string {
  const count = hold.changes.length + hold.moreChanges;
  const found =
    hold.reason === "refs_changed"
      ? `${count} ref${count === 1 ? "" : "s"} of ${hold.repo} changed in a way the app's own pushes don't explain: ${hold.changes
          .slice(0, 5)
          .map((c) => c.ref)
          .join(", ")}${count > 5 ? ", ..." : ""}.`
      : `The refs of ${hold.repo} couldn't be read after a push, so the check couldn't be completed${hold.detail ? ` (${hold.detail})` : ""}.`;
  const stopped = hold.stopped.length ? ` Stopped: ${hold.stopped.join("; ")}.` : "";
  return `${found}${stopped} ${HARDEN_SECURITY_HOLD_TEXT.howToLift}`;
}

/**
 * The cloud sandboxes' own records: each security hold (one row per held session, which stays
 * until a person lifts it in Settings › Sandboxes, whatever happens to its inbox notice), each
 * sandbox whose required stop failed, and a row when either record can't be read. A project
 * that is archived or unknown puts its row on the line for work without a project.
 */
const sandboxItems: DashboardSource = {
  id: "sandboxes",
  collect: ({ sandboxes, projects, deps }) => {
    if (!sandboxes) return [];
    const at = deps.now().toISOString();
    const owner = (id: string | null) => (id && projects.has(id) ? id : DASHBOARD_NO_PROJECT);
    const high = { priority: "high" as const };
    const out: Draft[] = sandboxes.holds.map((hold) => ({
      ...blank(
        holdKey(hold.sessionId),
        "security_hold",
        owner(hold.projectId),
        `A sandbox session of ${hold.repo} is held by a security notice`,
        hold.raisedAt,
      ),
      ...high,
      sessionId: hold.sessionId,
      detail: holdDetail(hold),
    }));
    if (sandboxes.holdsUnreadable) {
      out.push({
        ...blank(
          `${SANDBOX_RECORDS_KEY}security-holds`,
          "security_hold",
          DASHBOARD_NO_PROJECT,
          "A sandbox security record can't be read: every sandbox session is held",
          at,
        ),
        ...high,
        detail:
          "The security holds, or the record of the ref checks owed after sandbox pushes, couldn't be read, so every session in a cloud sandbox is held until it is repaired in Settings › Sandboxes › Security holds on the computer running the app.",
      });
    }
    for (const u of sandboxes.unstopped) {
      out.push({
        ...blank(
          `sandbox-stop:${u.backend}:${u.name}`,
          "sandbox_stop_failed",
          owner(u.projectId),
          `Sandbox ${u.name} must stop, and its stop failed`,
          u.since,
        ),
        ...high,
        sessionId: u.sessionId,
        detail: `Why it must stop: ${u.reason}. Stops tried: ${u.attempts}; the last failed: ${u.lastError}. The app tries again every minute and nothing reaches the sandbox meanwhile; if it keeps failing, stop it with the provider.`,
      });
    }
    if (sandboxes.mustStopUnreadable) {
      out.push({
        ...blank(
          `${SANDBOX_RECORDS_KEY}must-stop`,
          "sandbox_stop_failed",
          DASHBOARD_NO_PROJECT,
          "The record of sandboxes that must stop can't be read",
          at,
        ),
        ...high,
        detail: `Every sandbox of this install is treated as one that must stop until the record is repaired in Settings › Sandboxes on the computer running the app.`,
      });
    }
    return out;
  },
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
