import { z } from "zod";
import { Id, Timestamp } from "./common";
import { GithubChecksSummary, Mergeable, ReviewDecision } from "./github";
import { DashboardScore } from "./harden-dashboard-scores";

/**
 * The Dashboard (`docs/codeharden-dashboard.md`): one list, across every project, of what waits
 * on a person, with a brief, two scores and the action that moves each item on. A fork-only
 * feature (`/api/harden/dashboard`). Text in these shapes that came from GitHub or an agent is
 * redacted by the server and is only ever shown, never followed.
 */

/**
 * The `projectId` of items that belong to no project: the orchestrator's questions and
 * approvals, and anything else the inbox raises without one. They get a line of their own.
 */
export const DASHBOARD_NO_PROJECT = "no-project";
export const DASHBOARD_NO_PROJECT_NAME = "Orchestrator and other work without a project";

/** What an item is. The page reads this, never which source the item came from. */
export const DashboardItemKind = z.enum([
  "pull_request",
  /** An upstream-sync pull request: the owner's decision, never a plain merge. */
  "sync_pull_request",
  "question",
  "approval",
  "failed_run",
  /** Factory work that stopped without a pull request (Retry or Dismiss). */
  "factory_stopped",
  "spec",
  "setup_change",
  "conflict",
  "triage",
  /** Anything else the inbox holds that waits on a person (a paused loop, a regression, ...). */
  "blocker",
  "held_issue",
  /**
   * A session held by a security notice about its sandbox's push (`HardenSecurityHold`), or
   * every sandbox session held because the holds record can't be read. Lifted only in
   * Settings › Sandboxes on the computer running the app.
   */
  "security_hold",
  /**
   * A cloud sandbox that must stop until its stop is confirmed (it needs a person once a stop
   * failed), or the record of them can't be read.
   */
  "sandbox_must_stop",
  /**
   * A cloud sandbox kept by the archive rule: its session is archived, continues elsewhere or is
   * gone, and its clone may hold work that isn't pushed. Delete follows the archive rule.
   */
  "sandbox_kept",
  /** A cloud backend that reached its monthly spending cap, or whose month can't be counted. */
  "sandbox_spending",
  /** A public link to a sandbox preview that is still open. */
  "public_link",
]);
export type DashboardItemKind = z.infer<typeof DashboardItemKind>;

/** Where an item stands, for its chips and the state filter. */
export const DashboardItemState = z.enum([
  "ready",
  "failing",
  "conflicts",
  "changes_requested",
  "review_required",
  "checks_pending",
  "in_progress",
  "draft",
  "waiting",
  "failed",
  "held",
]);
export type DashboardItemState = z.infer<typeof DashboardItemState>;

export const DashboardPriority = z.enum(["high", "normal", "low"]);
export type DashboardPriority = z.infer<typeof DashboardPriority>;

/** What a person can do with an item from the dashboard (`docs/codeharden-dashboard.md`, "Actions"). */
export const DashboardActionKind = z.enum([
  "merge",
  "sync_decision",
  "answer",
  "take_recommendation",
  "approve",
  "deny",
  "retry",
  "dismiss",
  "approve_spec",
  "release_hold",
  "run_setup",
  "open",
  /** Delete a kept sandbox by the archive rule (the Sandboxes page's Delete, never forced). */
  "delete_sandbox",
  /** Revoke a public preview link (the session strip's Revoke). */
  "revoke_link",
]);
export type DashboardActionKind = z.infer<typeof DashboardActionKind>;

/**
 * Actions answered on this computer only; the route refuses any listed here from another device.
 * Revoking a public link is kept to the computer that made it, as the owner asked.
 */
export const DASHBOARD_LOCAL_ONLY_ACTIONS: readonly DashboardActionKind[] = ["revoke_link"];

/** Actions the page runs itself (navigation), never sent to the action route. */
export const DASHBOARD_NAVIGATION_ACTIONS: readonly DashboardActionKind[] = [
  "open",
  "answer",
  "sync_decision",
];

/** One action an item offers now. */
export const DashboardAction = z.object({
  kind: DashboardActionKind,
  label: z.string().max(60),
  /** The row's button; the others go in its menu. At most one per item. */
  primary: z.boolean(),
  /** Asks before it runs, with what it will do. */
  confirm: z.boolean(),
});
export type DashboardAction = z.infer<typeof DashboardAction>;

/** Where an item leads. `to` is a path inside the app; `url` a page outside it. */
export const DashboardLink = z.object({
  /** `settings`: the settings page where it is decided (a security hold is lifted there). */
  kind: z.enum(["pr", "issue", "session", "inbox", "factory_item", "project", "docs", "settings"]),
  label: z.string().max(120),
  to: z.string().max(400).optional(),
  url: z.url({ protocol: /^https?$/ }).optional(),
});
export type DashboardLink = z.infer<typeof DashboardLink>;

/**
 * The most files an acknowledgement lists (and the facts keep). A pull request with more
 * protected or sensitive files isn't merged from the Dashboard: a person can't vouch for what the
 * dialog can't show.
 */
export const DASHBOARD_ACK_PATHS_MAX = 200;

/** How a merge from the Dashboard lands: a merge commit, a squash or a rebase. */
export const DashboardMergeMethod = z.enum(["merge", "squash", "rebase"]);
export type DashboardMergeMethod = z.infer<typeof DashboardMergeMethod>;

/** What the server knows about an item's pull request, read from its own projection. */
export const DashboardPrFacts = z.object({
  number: z.int().positive(),
  url: z.url({ protocol: /^https?$/ }),
  headSha: z.string().nullable(),
  headBranch: z.string(),
  baseBranch: z.string(),
  author: z.string().nullable(),
  draft: z.boolean(),
  /**
   * The head's checks as the dashboard counts them: `passed` is real successes only; skipped and
   * neutral ones (`skipped`) are neither passed nor failed, so they never make a pull request Ready.
   */
  checks: GithubChecksSummary.pick({
    total: true,
    passed: true,
    failed: true,
    pending: true,
  }).extend({ skipped: z.int().nonnegative().optional() }),
  /** The names of the checks that failed. */
  failingChecks: z.array(z.string()).max(20),
  reviewDecision: ReviewDecision,
  /** Reviewers whose latest verdict is an approval and who have write access. */
  approvals: z.int().nonnegative(),
  mergeable: Mergeable,
  /** Lines and files, once the changed files were read for this head; null until then. */
  additions: z.int().nonnegative().nullable(),
  deletions: z.int().nonnegative().nullable(),
  changedFiles: z.int().nonnegative().nullable(),
  /** Sensitive areas the files touch ("CI and release", "Dependencies", ...). */
  sensitive: z.array(z.string()).max(10),
  /**
   * Protected paths it changes, every one up to `DASHBOARD_ACK_PATHS_MAX` (more than that is never
   * merged from here: the pull request is where they are reviewed).
   */
  protectedPaths: z.array(z.string()).max(DASHBOARD_ACK_PATHS_MAX),
  /**
   * How a merge from here lands: a merge commit wherever the repository allows one (how this
   * fork's history is read), else the method it does allow. The confirm names it.
   */
  mergeMethod: DashboardMergeMethod.optional(),
  openedAt: Timestamp.nullable(),
  /**
   * A hash of what a merge is decided on: the head, the checks (counts and the names of those that
   * passed, failed or were skipped), the review and who approved, mergeability, draft, and every
   * reason to acknowledge with its specifics. A merge sends the one the person saw; the server
   * refuses it (`state_changed`) when it differs.
   */
  fingerprint: z.string().min(1).max(64),
});
export type DashboardPrFacts = z.infer<typeof DashboardPrFacts>;

/**
 * A question's text and options, or an approval request's title and command, for the dialog
 * (redacted). For an approval `options` are the decisions and `questionId` is its request id.
 */
export const DashboardQuestionFacts = z.object({
  questionId: Id,
  text: z.string().max(4000),
  options: z.array(z.string().max(300)).max(20),
  /** More than one question, several answers or free text only: answered in the inbox. */
  needsInbox: z.boolean(),
  /** Asked by a project manager or the orchestrator. */
  fromRole: z.enum(["orchestrator", "pm", "agent"]),
});
export type DashboardQuestionFacts = z.infer<typeof DashboardQuestionFacts>;

/** The option "Take the recommendation" answers with, exactly as shown. */
export const DashboardRecommendation = z.object({
  questionId: Id,
  option: z.string().max(300),
  /** Why it counts as the recommendation. */
  why: z.enum(["labelled", "first_option_from_manager"]),
});
export type DashboardRecommendation = z.infer<typeof DashboardRecommendation>;

/** The brief: a few sentences, then the five bullets. */
export const DashboardSummary = z.object({
  /** `model`: written by the utility model; `facts`: written by code from the facts. */
  source: z.enum(["model", "facts"]),
  text: z.string().max(1200),
  objective: z.string().max(400),
  impact: z.string().max(400),
  risk: z.string().max(400),
  confidence: z.string().max(400),
  concerns: z.string().max(400),
});
export type DashboardSummary = z.infer<typeof DashboardSummary>;

/** The brief and the scores, and what they were made for. */
export const DashboardAssessment = z.object({
  /** Null for items that aren't a merge decision. */
  confidence: DashboardScore.nullable(),
  risk: DashboardScore.nullable(),
  summary: DashboardSummary,
  /** The head commit the scores were made for. */
  head: z.string().nullable(),
  computedAt: Timestamp,
});
export type DashboardAssessment = z.infer<typeof DashboardAssessment>;

/**
 * A reason a merge asks the person to look first (`docs/codeharden-dashboard.md`, "Actions and
 * their guards"): Merge stays offered, behind one checkbox per reason.
 */
export const DashboardMergeAckId = z.enum([
  /** Protected and sensitive files, grouped by file: one tick for the lot. */
  "protected_files",
  "untrusted_author",
  "large_change",
  "no_tests",
]);
export type DashboardMergeAckId = z.infer<typeof DashboardMergeAckId>;

/**
 * One file a "Protected and sensitive files" acknowledgement vouches for, listed once, with why
 * ("protected", "CI and release", "Auth, tokens, secrets", "test", ...).
 */
export const DashboardAckFile = z.object({
  /** The path as shown (redacted). */
  path: z.string().max(300),
  why: z.array(z.string().max(60)).min(1).max(10),
  /** The path's name was hidden because it looks like a secret; two such paths may differ. */
  hidden: z.literal(true).optional(),
});
export type DashboardAckFile = z.infer<typeof DashboardAckFile>;

/**
 * One reason to acknowledge, with its specifics and the checkbox's words. Its text and files are
 * part of the pull request's fingerprint, so a reason that changes at the same head refuses a merge
 * ticked against the old one (`state_changed`).
 */
export const DashboardMergeAck = z.object({
  id: DashboardMergeAckId,
  /** What it is, with the specifics: "Changes 3 protected or sensitive files." */
  reason: z.string().max(400),
  /** The checkbox: "I reviewed the changes to these 3 files". */
  confirm: z.string().max(300),
  /** Every file the person vouches for, each once with why, never cut (more blocks Merge). */
  files: z.array(DashboardAckFile).max(DASHBOARD_ACK_PATHS_MAX).optional(),
});
export type DashboardMergeAck = z.infer<typeof DashboardMergeAck>;

/** One row. */
export const DashboardItem = z.object({
  /**
   * Stable key: `pr:<project>:<n>`, `inbox:<id>`, `factory:<project>:<item>`, `held:<project>:<n>`,
   * `sandbox-hold:<session>`, `sandbox-stop:<backend>:<name>`, `sandbox-kept:<backend>:<name>`,
   * `sandbox-spend:<backend>`, `public-link:<session>`, `sandbox-records:<which>`.
   */
  id: z.string().min(1).max(300),
  kind: DashboardItemKind,
  projectId: Id,
  title: z.string().max(400),
  priority: DashboardPriority,
  /** It waits on a person (the sidebar badge counts these). */
  needsYou: z.boolean(),
  state: DashboardItemState,
  /** The factory's or inbox's words for what is needed ("Review and merge PR #12"). */
  need: z.string().max(200).nullable(),
  createdAt: Timestamp,
  updatedAt: Timestamp,
  pr: DashboardPrFacts.nullable(),
  links: z.array(DashboardLink),
  actions: z.array(DashboardAction),
  question: DashboardQuestionFacts.nullable(),
  recommendation: DashboardRecommendation.nullable(),
  assessment: DashboardAssessment,
  /** A model brief is on its way; the page asks again shortly. */
  pending: z.boolean(),
  /**
   * Why an action the person might expect isn't offered here ("Merge isn't offered here: a check
   * failed"; "Revoke link is on the computer running the app"), shown on the row.
   */
  note: z.string().max(400).nullable().optional(),
  /**
   * What a merge of this pull request asks the person to acknowledge, one checkbox each; empty
   * (or absent) when the plain confirm is enough. A merge must acknowledge exactly these.
   */
  mergeAcknowledgements: z.array(DashboardMergeAck).max(10).optional(),
  /**
   * A pull request whose changed files (and labels) are being read for this head: the row says
   * so, with when the Dashboard last finished a read (reads are spaced out), instead of a Merge
   * that isn't decided yet.
   */
  filesReading: z.object({ lastReadAt: Timestamp.nullable() }).nullable().optional(),
  refs: z.object({
    inboxItemId: Id.nullable(),
    factoryItemId: Id.nullable(),
    sessionId: Id.nullable(),
    issueNumber: z.int().positive().nullable(),
    /** The spec version an `approve_spec` approves. */
    specVersion: Timestamp.nullable(),
    /** The cloud sandbox a `delete_sandbox` deletes. Absent for other items. */
    sandbox: z
      .object({ backend: z.string().min(1).max(64), name: z.string().min(1).max(200) })
      .nullable()
      .optional(),
  }),
});
export type DashboardItem = z.infer<typeof DashboardItem>;

/** A project line's figures. Each but `running` filters the project's list to those items. */
export const DashboardProjectStats = z.object({
  running: z.int().nonnegative(),
  openPrs: z.int().nonnegative(),
  ready: z.int().nonnegative(),
  failing: z.int().nonnegative(),
  blockers: z.int().nonnegative(),
  questions: z.int().nonnegative(),
  approvals: z.int().nonnegative(),
  failures: z.int().nonnegative(),
  needsYou: z.int().nonnegative(),
  /**
   * Held: issues held out of the factory and specs waiting for approval (a person's choice or a
   * planned stop, not something broken), kept apart from Blockers.
   */
  held: z.int().nonnegative(),
  /** The project's open GitHub issues the app knows (`DashboardProjectLine.issues`). */
  issues: z.int().nonnegative(),
});
export type DashboardProjectStats = z.infer<typeof DashboardProjectStats>;
export type DashboardStatKey = keyof DashboardProjectStats;

/** Held kinds: shown as "Held", never as Blockers. */
const HELD_KINDS: ReadonlySet<DashboardItemKind> = new Set(["held_issue", "spec"]);

/** Blocker kinds: a Blocker only while it waits on a person, so Blockers never exceed Needs you. */
const BLOCKER_KINDS: ReadonlySet<DashboardItemKind> = new Set([
  "failed_run",
  "factory_stopped",
  "setup_change",
  "conflict",
  "triage",
  "blocker",
  "security_hold",
  "sandbox_must_stop",
  "sandbox_kept",
  "sandbox_spending",
]);

/**
 * The project-line figures an item counts towards (`running` is sessions, never items). The
 * server counts with it and the page filters with it, so a figure and its filter always agree.
 */
export function dashboardStatsOf(
  item: Pick<DashboardItem, "kind" | "state" | "needsYou">,
): Exclude<DashboardStatKey, "running" | "issues">[] {
  const out: Exclude<DashboardStatKey, "running" | "issues">[] = [];
  const pr = item.kind === "pull_request" || item.kind === "sync_pull_request";
  if (pr) out.push("openPrs");
  if (pr && item.state === "ready") out.push("ready");
  if (
    pr &&
    (item.state === "failing" || item.state === "conflicts" || item.state === "changes_requested")
  ) {
    out.push("failing");
  }
  if (BLOCKER_KINDS.has(item.kind) && item.needsYou) out.push("blockers");
  if (HELD_KINDS.has(item.kind)) out.push("held");
  if (item.kind === "question") out.push("questions");
  if (item.kind === "approval") out.push("approvals");
  if (item.kind === "failed_run" || item.kind === "factory_stopped") out.push("failures");
  if (item.needsYou) out.push("needsYou");
  return out;
}

/** One open GitHub issue on a project line, from the app's own sync (redacted title). */
export const DashboardIssue = z.object({
  number: z.int().positive(),
  title: z.string().max(400),
  url: z.url({ protocol: /^https?$/ }),
  updatedAt: Timestamp,
});
export type DashboardIssue = z.infer<typeof DashboardIssue>;

/** At most this many open issues are listed on a line (`stats.issues` counts them all). */
export const DASHBOARD_LINE_ISSUES_MAX = 50;

export const DashboardProjectLine = z.object({
  projectId: Id,
  name: z.string(),
  stats: DashboardProjectStats,
  /** Its open issues, most recently updated first, for the "Open issues" figure's list. */
  issues: z.array(DashboardIssue).max(DASHBOARD_LINE_ISSUES_MAX),
});
export type DashboardProjectLine = z.infer<typeof DashboardProjectLine>;

/** Where model briefs stand today. */
export const DashboardSummariesStatus = z.object({
  enabled: z.boolean(),
  usedToday: z.int().nonnegative(),
  dailyCap: z.int().nonnegative(),
  /** `available`: briefs are written; `none`: no provider can; `capped`: today's cap is used; `off`. */
  model: z.enum(["available", "none", "capped", "off"]),
});
export type DashboardSummariesStatus = z.infer<typeof DashboardSummariesStatus>;

/** `GET /api/harden/dashboard`. */
export const DashboardRollup = z.object({
  generatedAt: Timestamp,
  projects: z.array(DashboardProjectLine),
  items: z.array(DashboardItem),
  summaries: DashboardSummariesStatus,
  /** False when the dashboard's file couldn't be read; `message` says what that means. */
  storage: z.object({ ok: z.boolean(), message: z.string().nullable() }),
  /**
   * The server runs with the scripted Fake provider: development, tests and the app's own Dev
   * preview, never a normal install. Only then does the page offer demo data (a seeded scenario
   * in the browser; nothing is sent to the server). Absent otherwise.
   */
  devPreview: z.literal(true).optional(),
});
export type DashboardRollup = z.infer<typeof DashboardRollup>;

/** `GET /api/harden/dashboard/count`: the sidebar badge. */
export const DashboardCount = z.object({
  needsYou: z.int().nonnegative(),
  total: z.int().nonnegative(),
});
export type DashboardCount = z.infer<typeof DashboardCount>;

/** `POST /api/harden/dashboard/actions`. */
export const DashboardActionRequest = z.object({
  itemId: z.string().min(1).max(300),
  action: DashboardActionKind,
  /** Merge: the head the person saw; a different head is refused. */
  head: z.string().min(7).max(64).optional(),
  /** Merge: the facts' fingerprint the person saw (`DashboardPrFacts.fingerprint`). */
  seen: z.string().min(1).max(64).optional(),
  /** Merge: the reasons the person ticked; must equal the item's `mergeAcknowledgements` now. */
  acknowledged: z.array(DashboardMergeAckId).max(10).optional(),
  /** Take the recommendation: the option the person saw; a different one is refused. */
  recommendation: z.string().max(300).optional(),
  /** Approve the spec: the version the person saw. */
  specVersion: Timestamp.optional(),
});
export type DashboardActionRequest = z.infer<typeof DashboardActionRequest>;

export const DashboardActionResult = z.object({
  ok: z.literal(true),
  message: z.string(),
});
export type DashboardActionResult = z.infer<typeof DashboardActionResult>;

/** Why an action was refused (the 409's `code`). */
export const DashboardActionRefusal = z.enum([
  "not_found",
  "not_offered",
  "head_changed",
  "head_required",
  "sync_no_merge",
  "recommendation_changed",
  "spec_changed",
  "this_computer_only",
  /** What a merge is decided on changed since the person looked (`seen`). */
  "state_changed",
  /** A merge with a failed or missing check, changes requested or conflicts. */
  "merge_blocked",
  /** A merge that didn't acknowledge exactly the reasons the server computes now. */
  "acknowledge_required",
  "not_merged",
  "not_deleted",
]);
export type DashboardActionRefusal = z.infer<typeof DashboardActionRefusal>;

/** The most model briefs a day a person can allow. */
export const DASHBOARD_DAILY_CAP_MAX = 500;

/** `GET|PUT /api/harden/dashboard/settings`. */
export const DashboardSettings = z.object({
  summaries: z
    .object({
      /** Write briefs and score adjustments with the utility model. */
      enabled: z.boolean().default(true),
      /** At most this many model briefs per local day. */
      dailyCap: z.int().min(0).max(DASHBOARD_DAILY_CAP_MAX).default(40),
    })
    .prefault({}),
});
export type DashboardSettings = z.infer<typeof DashboardSettings>;

/** `POST /api/harden/dashboard/refresh`: write one item's brief again (or every item's). */
export const DashboardRefreshRequest = z.object({ itemId: z.string().min(1).max(300).optional() });
export type DashboardRefreshRequest = z.infer<typeof DashboardRefreshRequest>;

/** Its answer: how many cached briefs were forgotten. */
export const DashboardRefreshResult = z.object({ forgotten: z.int().nonnegative() });
export type DashboardRefreshResult = z.infer<typeof DashboardRefreshResult>;
