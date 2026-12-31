import { join } from "node:path";
import {
  ACTIVE_SESSION_STATUSES,
  type DashboardMergeMethod,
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
import { ownedPr } from "../../services/factory/pr-status";
import { recoverable } from "../../services/factory/recover";
import { specPending } from "../../services/factory/spec-approval";
import { ACTIVE_STAGES, OWNED_STAGES, VIEW_ITEMS } from "../../services/factory/store";
import { isHardenedForkCheckout } from "../../services/harden/checkout";
import { retryRunFailed } from "../../services/inbox-retry";
import { ciAnswersOf } from "../ci-answers";
import { hasGithubRepository } from "../github-project";
import { HardenSandboxService } from "../sandboxes/wrapper";
import { recordAcknowledged } from "../verification/page-actions";
import { verificationOf } from "../verification/routes";
import type {
  DashboardDeps,
  DashboardFactoryView,
  FactoryNeedRecord,
  HistoryEventRow,
} from "./deps";
import { SYNC_QUARANTINE_CHECK } from "./facts";
import { deleteSandbox, revokeLink, sandboxView } from "./sandbox-deps";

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
  "issue.opened",
  "issue.labeled",
  "issue.updated",
  "issue.commented",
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
    const openIssues = hasGithubRepository(s.github, projectId)
      ? ctx.github.openIssues(projectId)
      : [];
    return {
      needs,
      held: openIssues.length ? heldIssues(ctx, projectId, loop, all) : [],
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
    // GitHub's only: a project's own work, kept on this computer, is decided on its Work tab.
    openPrs: (projectId) =>
      hasGithubRepository(s.github, projectId) ? s.github.data.prs(projectId, "open") : [],
    ciPassed: (pr) => ciAnswersOf(s).of(pr),
    factory,
    transcriptItem: (sessionId, itemId) => s.sessionRepo.item(sessionId, itemId)?.item ?? null,
    viewerLogin: () => ctx.github.viewerLogin().catch(() => null),
    prFiles: async (projectId, number) => {
      const diff = await s.github.getPrDiff(githubPrId(projectId, number));
      const status = diff.headSha ? await quarantineStatus(s, projectId, diff.headSha) : undefined;
      const repo = await repoSettings(s, projectId);
      return {
        headSha: diff.headSha,
        files: diff.files.map(({ patch: _patch, ...file }) => file),
        labels: await prLabels(s, projectId, number),
        quarantine: status?.text,
        ...(status?.foreign ? { quarantineForeign: true } : {}),
        changedFiles: diff.changedFiles,
        mergeMethod: repo?.mergeMethod,
        ...(repo?.defaultBranch ? { defaultBranch: repo.defaultBranch } : {}),
      };
    },
    // Read from the checkout's own files, never from a project field an agent can change.
    hardenedFork: (projectId) => {
      const project = s.projects.list().find((p) => p.id === projectId);
      return project ? isHardenedForkCheckout(project.path) : false;
    },
    refreshPr: async (projectId, number) => {
      await s.github.getPrStatus(projectId, number);
    },
    openIssues: (projectId) =>
      hasGithubRepository(s.github, projectId) ? ctx.github.openIssues(projectId) : [],
    complete: (job, system, prompt) => s.utility.complete(job, system, prompt),
    modelAvailable: () => s.runner.isConnected() && s.runner.providers().length > 0,
    historyEvents: (afterSeq, limit) => historyRows(s, afterSeq, limit),
    sandboxes: () => sandboxView(s),
    // The server's own `enableFakeProvider`, as the sandboxes were given it at start.
    fakeProvider: () => s.sandboxes instanceof HardenSandboxService && s.sandboxes.fake,
    act: {
      // The method the person saw in the confirm: a merge commit wherever the repository allows
      // one (`repoSettings`), as this fork lands pull requests; GitHub refuses one it doesn't.
      merge: async (projectId, number, sha, method) =>
        s.github.mergePr(githubPrId(projectId, number), { method, sha }),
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
      deleteSandbox: (backend, name) => deleteSandbox(s, backend, name),
      revokeLink: (sessionId, remote) => revokeLink(s, sessionId, remote),
      acknowledged: (projectId, number, head, ids) => {
        recordAcknowledged(verificationOf(s).pageCtx(), projectId, number, head, ids);
      },
    },
    file: dashboardFile(s.paths.home),
    log: (message) => console.warn(`[codeharden] dashboard: ${message}`),
  };
}

/**
 * A pull request's labels (a `sync-*` label marks an upstream sync whatever its branch is
 * called), read once per head with its files, in the background; null when they couldn't be.
 */
async function prLabels(s: AppServices, projectId: string, number: number) {
  try {
    const repo = s.github.githubRepo(projectId);
    const res = await s.github.client.run((octokit) =>
      octokit.rest.issues.listLabelsOnIssue({
        owner: repo.owner,
        repo: repo.repo,
        issue_number: number,
        per_page: 100,
      }),
    );
    return res.data.map((l) => l.name).slice(0, 100);
  } catch {
    return null;
  }
}

/** The login GitHub gives the Actions app's token, which the sync rule's workflow posts with. */
export const ACTIONS_BOT_LOGIN = "github-actions[bot]";

/**
 * The "Sync quarantine" status on a head (`SYNC_QUARANTINE_CHECK`) as the sync rule's workflow
 * wrote it: the newest one the GitHub Actions app created, whose text says whether the quarantine
 * applies (a pass alone doesn't). One posted by anyone else isn't the rule's and isn't believed
 * (`foreign`). Undefined when the statuses couldn't be read. Exported for tests.
 */
export function syncRuleStatus(
  statuses: ReadonlyArray<{
    context: string;
    description?: string | null;
    creator?: { login?: string } | null;
  }>,
): { text: string | null; foreign: boolean } {
  // Newest first, as GitHub lists them.
  const named = statuses.filter((st) => st.context === SYNC_QUARANTINE_CHECK);
  const rule = named.find((st) => st.creator?.login === ACTIONS_BOT_LOGIN);
  return {
    text: rule ? (rule.description ?? "").slice(0, 300) : null,
    foreign: named.some((st) => st.creator?.login !== ACTIONS_BOT_LOGIN),
  };
}

async function quarantineStatus(s: AppServices, projectId: string, sha: string) {
  try {
    const repo = s.github.githubRepo(projectId);
    const res = await s.github.client.run((octokit) =>
      octokit.rest.repos.listCommitStatusesForRef({
        owner: repo.owner,
        repo: repo.repo,
        ref: sha,
        per_page: 100,
      }),
    );
    return syncRuleStatus(res.data);
  } catch {
    return undefined;
  }
}

/**
 * The repository's own settings, from one read: how it lets a pull request land, a merge commit
 * preferred (this fork's history is read by merge commits, `scripts/harden/release.sh`, so a merge
 * from the Dashboard lands as one wherever the repository allows it, else as the method it does
 * allow; undefined when none is: the merge then asks for a merge commit and GitHub refuses it),
 * and its default branch. Undefined when they couldn't be read.
 */
async function repoSettings(
  s: AppServices,
  projectId: string,
): Promise<{ mergeMethod?: DashboardMergeMethod; defaultBranch?: string } | undefined> {
  try {
    const repo = s.github.githubRepo(projectId);
    const res = await s.github.client.run((octokit) =>
      octokit.rest.repos.get({ owner: repo.owner, repo: repo.repo }),
    );
    const branch = typeof res.data.default_branch === "string" ? res.data.default_branch : "";
    return {
      mergeMethod: chooseMergeMethod(res.data),
      ...(branch ? { defaultBranch: branch.slice(0, 255) } : {}),
    };
  } catch {
    return undefined;
  }
}

/** Merge commit, else squash, else rebase, among what the repository allows. */
export function chooseMergeMethod(allowed: {
  allow_merge_commit?: boolean;
  allow_squash_merge?: boolean;
  allow_rebase_merge?: boolean;
}): DashboardMergeMethod | undefined {
  if (allowed.allow_merge_commit !== false) return "merge";
  if (allowed.allow_squash_merge !== false) return "squash";
  if (allowed.allow_rebase_merge !== false) return "rebase";
  return undefined;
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
      syncedIssues: sql<
        string | null
      >`case when ${events.type} = 'github.synced' then (select json_group_array(json_extract(value, '$.number')) from json_each(${events.payload}, '$.issues') where json_extract(value, '$.state') = 'open') end`.mapWith(
        text,
      ),
      issueProjectId: field("$.issue.projectId"),
      issueNumber: sql<number | null>`json_extract(${events.payload}, '$.issue.number')`.mapWith(
        (value: unknown) => (value === null || value === undefined ? null : Number(value)),
      ),
      issueState: field("$.issue.state"),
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
  return rows.map(({ syncedPrs, syncedIssues, ...row }) => ({
    ...row,
    syncedOpen: syncedPrs ? (JSON.parse(syncedPrs) as number[]) : null,
    syncedIssuesOpen: syncedIssues ? (JSON.parse(syncedIssues) as number[]) : null,
  }));
}
