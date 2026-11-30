import { join } from "node:path";
import {
  ACTIVE_SESSION_STATUSES,
  FACTORY_HOLD_LABEL,
  type FactoryItem,
  factoryNeed,
  factoryNeedLabel,
  githubPrId,
} from "@codeden/contracts";
import { and, asc, gt, inArray, sql } from "drizzle-orm";
import { events } from "../../db/schema";
import type { AppServices } from "../../services/container";
import { heldIssues, issueHeld } from "../../services/factory/hold";
import { takenIn } from "../../services/factory/intake";
import { ownedPr } from "../../services/factory/pr-status";
import { recoverable } from "../../services/factory/recover";
import { specPending } from "../../services/factory/spec-approval";
import { ACTIVE_STAGES, OWNED_STAGES, VIEW_ITEMS } from "../../services/factory/store";
import { retryRunFailed } from "../../services/inbox-retry";
import { HardenSandboxService } from "../sandboxes/wrapper";
import type {
  DashboardDeps,
  DashboardFactoryView,
  DashboardSandboxView,
  FactoryNeedRecord,
  HistoryEventRow,
} from "./deps";

/** The event types the trend replays. */
export const HISTORY_EVENT_TYPES = [
  "github.synced",
  "pr.opened",
  "pr.updated",
  "pr.merged",
  "pr.closed",
  "pr.checks_passed",
  "pr.checks_failed",
  "pr.review_requested",
  "review.submitted",
  "inbox.created",
  "inbox.updated",
];

const DAY_MS = 24 * 60 * 60 * 1000;

/** The dashboard's file under the home. */
export function dashboardFile(home: string): string {
  return join(home, "harden-dashboard.json");
}

/** The real port, over the app's services. */
export function servicesDeps(s: AppServices): DashboardDeps {
  const ctx = s.factory.ctx;
  const now = () => ctx.now();

  const factory = (projectId: string): DashboardFactoryView => {
    const project = s.projects.get(projectId);
    // What waits on a person is read by stage, without the view's limit (as the digest's
    // `needsYouItems` does): an old escalation or pending spec never falls off. The capped list
    // only serves the held issues (as the factory panel) and the count of recent reverts.
    const all = ctx.store.items(projectId, undefined, { limit: VIEW_ITEMS });
    const at = now().getTime();
    const specs = ctx.store.items(projectId, ["building"]).filter(specPending);
    const owned = ctx.store.items(projectId, OWNED_STAGES);
    const active = ctx.store.items(projectId, ACTIVE_STAGES);
    const needs: FactoryNeedRecord[] = [...owned, ...specs].flatMap((item: FactoryItem) => {
      const open = ownedPr(ctx, item);
      const kind = factoryNeed(item, {
        now: at,
        ownsOpenPr: open !== null,
        recovering: recoverable(item),
        specPending: specPending(item),
      });
      if (!kind) return [];
      return [
        {
          itemId: item.id,
          title: item.title,
          need: kind,
          label: factoryNeedLabel(kind, {
            attempts: item.attempts,
            prNumber: open?.number ?? null,
          }),
          prNumber: open?.number ?? null,
          issue: item.issue,
          sessionId: item.builderSessionId,
          createdAt: item.createdAt,
          updatedAt: item.updatedAt,
          reason: item.reason,
          specVersion:
            item.specApproval?.state === "pending" ? item.specApproval.requestedAt : null,
        },
      ];
    });
    const loop = ctx.store.loopOrNew(projectId, now());
    const openIssues = ctx.github.isGithubProject(projectId)
      ? ctx.github.openIssues(projectId)
      : [];
    return {
      needs,
      held: openIssues.length ? heldIssues(ctx, projectId, loop, all, (i) => takenIn(loop, i)) : [],
      activePrs: new Set(active.flatMap((i) => (i.pr ? [i.pr.number] : []))),
      heldIssueNumbers: new Set(openIssues.filter(issueHeld).map((i) => i.number)),
      recentReverts: all.filter(
        (i) => i.source === "revert" && at - Date.parse(i.createdAt) < 30 * DAY_MS,
      ).length,
      trustedAuthors: project.factoryLimits.trustedAuthors,
      protectedPaths: project.factoryLimits.protectedPaths,
    };
  };

  return {
    now,
    projects: () => s.projects.list(),
    activeSessions: () => s.sessionRepo.list({ status: [...ACTIVE_SESSION_STATUSES] }),
    session: (id) => {
      try {
        return s.sessionRepo.get(id);
      } catch {
        return null;
      }
    },
    openInbox: () => s.inbox.list({ status: "open" }),
    openPrs: (projectId) => s.github.data.prs(projectId, "open"),
    factory,
    transcriptItem: (sessionId, itemId) => s.sessionRepo.item(sessionId, itemId)?.item ?? null,
    viewerLogin: () => ctx.github.viewerLogin().catch(() => null),
    prFiles: async (projectId, number) => {
      const diff = await s.github.getPrDiff(githubPrId(projectId, number));
      return {
        headSha: diff.headSha,
        files: diff.files.map(({ patch: _patch, ...file }) => file),
      };
    },
    complete: (job, system, prompt) => s.utility.complete(job, system, prompt),
    modelAvailable: () => s.runner.isConnected() && s.runner.providers().length > 0,
    historyEvents: (afterSeq, limit) => historyRows(s, afterSeq, limit),
    sandboxes: () => sandboxView(s),
    act: {
      merge: async (projectId, number, sha) =>
        s.github.mergePr(githubPrId(projectId, number), { method: "squash", sha }),
      resolveInbox: (id, req) => s.inbox.resolve(id, req),
      retryInbox: async (id) => {
        await retryRunFailed(
          {
            inbox: s.inbox,
            repo: s.sessionRepo,
            sessions: s.sessions,
            runnable: (provider) => s.factory.providerRunnableNow(provider),
          },
          id,
        );
      },
      retryFactory: async (projectId, itemId) => {
        s.factory.retry(projectId, itemId);
      },
      dismissFactory: async (projectId, itemId) => {
        s.factory.dismiss(projectId, itemId, {}, "user");
      },
      approveSpec: async (projectId, itemId, version) => {
        await s.factory.decideSpec(projectId, itemId, { decision: "approve", version });
      },
      releaseHold: async (projectId, issueNumber) => {
        await s.github.labelIssue(projectId, issueNumber, {
          add: [],
          remove: [FACTORY_HOLD_LABEL],
        });
      },
    },
    file: dashboardFile(s.paths.home),
    log: (message) => console.warn(`[codeharden] dashboard: ${message}`),
  };
}

/**
 * What the sandboxes hold for a person, from their own in-memory records: the security holds
 * (`SecurityHolds.view`) and the sandboxes whose stop failed (`MustStopBook`). Null before the
 * sandbox lifecycle has started (no holds or book yet) and in a server without sandboxes.
 */
function sandboxView(s: AppServices): DashboardSandboxView | null {
  const sandboxes = s.sandboxes;
  if (!(sandboxes instanceof HardenSandboxService)) return null;
  const holds = sandboxes.holds;
  const book = sandboxes.injection?.mustStop ?? null;
  if (!holds && !book) return null;
  const view = holds?.view(false);
  const records = book ? sandboxes.records() : [];
  return {
    holds: view?.holds ?? [],
    holdsUnreadable: view ? view.unreadable || view.refWatchUnreadable === true : false,
    unstopped: (book?.all() ?? []).flatMap((entry) => {
      if (entry.attempts === 0 || entry.lastError === null) return [];
      const record = records.find(
        (r) => r.backend === entry.backend && r.sandboxRef === entry.name && r.state !== "deleted",
      );
      return [
        {
          backend: entry.backend,
          name: entry.name,
          reason: entry.reason,
          since: entry.since,
          attempts: entry.attempts,
          lastError: entry.lastError,
          sessionId: record?.sessionId ?? null,
          projectId: record?.projectId ?? null,
        },
      ];
    }),
    mustStopUnreadable: book?.state()?.state === "unreadable",
  };
}

/** The trend's event rows, with SQLite reading only the fields it needs from each payload. */
function historyRows(s: AppServices, afterSeq: number, limit: number): HistoryEventRow[] {
  // `mapWith` keeps drizzle from decoding the extracted text with the payload column's JSON reader.
  const text = (value: unknown) => (value === null || value === undefined ? null : String(value));
  const field = (path: string) =>
    sql<string | null>`json_extract(${events.payload}, ${path})`.mapWith(text);
  const rows = s.db
    .select({
      seq: events.seq,
      type: events.type,
      ts: events.ts,
      prProjectId: field("$.pr.projectId"),
      prNumber: sql<number | null>`json_extract(${events.payload}, '$.pr.number')`.mapWith(
        (value: unknown) => (value === null || value === undefined ? null : Number(value)),
      ),
      prState: field("$.pr.state"),
      syncedProjectId: field("$.projectId"),
      syncedPrs: sql<
        string | null
      >`case when ${events.type} = 'github.synced' then (select json_group_array(json_extract(value, '$.number')) from json_each(${events.payload}, '$.prs') where json_extract(value, '$.state') = 'open') end`.mapWith(
        text,
      ),
      inboxId: field("$.item.id"),
      inboxKind: field("$.item.kind"),
      inboxStatus: field("$.item.status"),
      inboxProjectId: field("$.item.projectId"),
      inboxPriority: field("$.item.priority"),
      inboxNotify: field("$.item.notify"),
    })
    .from(events)
    .where(and(gt(events.seq, afterSeq), inArray(events.type, HISTORY_EVENT_TYPES)))
    .orderBy(asc(events.seq))
    .limit(limit)
    .all();
  return rows.map(({ syncedPrs, ...row }) => ({
    ...row,
    syncedOpen: syncedPrs ? (JSON.parse(syncedPrs) as number[]) : null,
  }));
}
