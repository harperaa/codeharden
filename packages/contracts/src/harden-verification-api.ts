import { z } from "zod";
import { Id, ReasoningEffort, Timestamp } from "./common";
import { ReviewVerdictSubmission } from "./factory-api";
import {
  VERIFICATION_TEXT_MAX,
  VerificationCause,
  VerificationCheckName,
  VerificationCheckResult,
  VerificationEscape,
  VerificationFixRound,
  VerificationOverride,
  VerificationRun,
} from "./harden-verification";
import { VerificationLocalTestsInput } from "./harden-verification-local";
import {
  emptyVerificationOutside,
  emptyVerificationWaiting,
  VERIFICATION_MERGE_ORDER_MAX,
  VerificationCaughtBefore,
  VerificationCiDocsOnly,
  VerificationClassRow,
  VerificationMergeOrderEntry,
  VerificationOriginRow,
  VerificationOutsideView,
  VerificationProcessRow,
  VerificationWaiting,
} from "./harden-verification-page";
import { VerificationSizeAllowance } from "./harden-verification-size";
import {
  VerificationNightly,
  VerificationPrHead,
  VerificationReleaseView,
  VerificationSyncView,
} from "./harden-verification-track";

export * from "./harden-verification-page";

const noCaught = () => ({ failed: 0, caught: 0, rate: null });
const noDocsOnly = () => ({ headsWithCi: 0, docsOnlyWithCi: 0, rate: null, ciMs: 0 });

export * from "./harden-verification-learning";
export * from "./harden-verification-shared-view";

/**
 * Verification settings, measures, the record file's state and the Verification page
 * (`docs/codeharden-verification-design.md` §3.3, §3.5, §4, §6). The runner's test-job protocol
 * is `harden-verification-local.ts`.
 */

/** The local test commands a person confirmed for a project (§3.2); off until confirmed. */
export const VerificationLocalTests = z.object({
  /** The whole suite, run once per green result. */
  test: z.string().min(1).max(500).nullable(),
  /** Tests related to given files, for faster reruns. */
  testRelated: z.string().min(1).max(500).nullable(),
  confirmedAt: Timestamp.nullable(),
});
export type VerificationLocalTests = z.infer<typeof VerificationLocalTests>;

/** Words in CI's failed job or check names that map to a cause, unless the page changes them. */
export const DEFAULT_VERIFICATION_CI_CAUSE_NAMES: Partial<Record<VerificationCause, string[]>> = {
  type_error: ["typecheck"],
  lint: ["lint"],
  test_failure: ["test"],
  build: ["build"],
};

/**
 * Where a project's CI check names came from: filled by code from the default branch's required
 * status checks (`branch_protection`) or from the checks every recently merged pull request
 * reported (`merged_prs`), and filled again by code while they stay one of those; or confirmed by
 * a person (`person`), which code never changes.
 */
export const VerificationCiChecksSource = z.enum(["merged_prs", "branch_protection", "person"]);
export type VerificationCiChecksSource = z.infer<typeof VerificationCiChecksSource>;

/** The check names that count as CI on a head (§3.2), and where they came from. */
export const VerificationCiChecks = z.object({
  names: z.array(z.string().min(1).max(200)).max(100),
  source: VerificationCiChecksSource,
  /**
   * `branch_protection` only: the GitHub App id a required check must come from, by name (GitHub
   * Actions is 15368). Only that app's check runs count for the name; a name without an entry
   * counts any check run or commit status of that name, as branch protection does.
   */
  appIds: z.record(z.string().min(1).max(200), z.int().positive()).optional(),
  confirmedAt: Timestamp.nullable(),
});
export type VerificationCiChecks = z.infer<typeof VerificationCiChecks>;

/** An outside review tool's name as a person confirms it (a login, an app, a scanner). */
const OutsideToolName = z.string().trim().min(1).max(200);

/** The outside review tools a person confirmed for a project (§3.3), and when. */
export const VerificationOutsideReviewers = z.object({
  names: z.array(OutsideToolName).max(50),
  confirmedAt: Timestamp.nullable(),
});
export type VerificationOutsideReviewers = z.infer<typeof VerificationOutsideReviewers>;

/**
 * The change classes whose reviewer a person may set (§3.1, "Review effort by change class").
 * `sensitive` is not one: a sensitive change always gets the factory's reviewer as it is.
 */
export const VerificationReviewClass = z.enum(["docs_only", "small", "ordinary"]);
export type VerificationReviewClass = z.infer<typeof VerificationReviewClass>;

/**
 * The reviewer for one change class: a model for the reviewer's provider and a reasoning effort,
 * each null for the factory's own (the tuning's reviewer model, the provider's default effort).
 */
export const VerificationClassReviewer = z.strictObject({
  model: z.string().trim().min(1).max(200).nullable(),
  effort: ReasoningEffort.nullable(),
});
export type VerificationClassReviewer = z.infer<typeof VerificationClassReviewer>;

/**
 * The reviewer per change class (phase 4b): a class without an entry, and `sensitive` always,
 * keep the factory's reviewer. The checks a run judges are the same in every class.
 */
export const VerificationReviewByClass = z.partialRecord(
  VerificationReviewClass,
  VerificationClassReviewer,
);
export type VerificationReviewByClass = z.infer<typeof VerificationReviewByClass>;

/** One project's verification settings; every field has its default. */
export const VerificationProjectSettings = z.object({
  /**
   * Verification mode: verify every qualifying pull request. What a person chose, and only that:
   * while `modeChosenAt` is null nobody ever did, this value says nothing and the mode is on
   * (`mode-choice.ts`). It stays `false` then, so an older build reads the file as before.
   */
  mode: z.boolean().default(false),
  /** When a person set `mode`; null: never, or before this was kept (`mode-choice.ts`). */
  modeChosenAt: Timestamp.nullable().default(null),
  /** When the project's one inbox message said the mode is on by default; null: not yet. */
  modeNoticeAt: Timestamp.nullable().default(null),
  localTests: VerificationLocalTests.default({ test: null, testRelated: null, confirmedAt: null }),
  ciCauseNames: z
    .partialRecord(VerificationCause, z.array(z.string().min(1).max(100)).max(20))
    .default(() => structuredClone(DEFAULT_VERIFICATION_CI_CAUSE_NAMES)),
  /** Null until filled from branch protection or merged pull requests, or confirmed by a person. */
  ciChecks: VerificationCiChecks.nullable().default(null),
  /** How long a fix round waits for the review's verdict to join CI's failures. */
  waitForReviewMinutes: z.int().min(0).max(240).default(10),
  /** How long an idle reviewer may go without a verdict before it is nudged, then replaced. */
  stallMinutes: z.int().min(1).max(1440).default(30),
  /** How long CI may stay pending before the run goes to a person. */
  ciPendingMinutes: z.int().min(1).max(1440).default(120),
  /** Most changed lines of a `small` change (§3.1, "Review effort by change class"). */
  smallChangeLines: z.int().min(0).max(10_000).default(50),
  /**
   * The outside review tools and code scanners whose findings count (§3.3, "Findings"): bot
   * logins, check run or app names, code scanning tool names. Empty until a person confirms them
   * on this computer; an unconfirmed tool's comment records nothing.
   */
  outsideReviewers: VerificationOutsideReviewers.default({ names: [], confirmedAt: null }),
  /** The reviewer's model and effort per change class; empty: the factory's reviewer for all. */
  reviewByClass: VerificationReviewByClass.default({}),
});
export type VerificationProjectSettings = z.infer<typeof VerificationProjectSettings>;

/**
 * A change to a project's verification settings (`PATCH …/verification/projects/:id/settings`,
 * this computer only; no MCP tool can send it): the mode, the reviewer per change class (replaced
 * whole), the confirmed outside review tools and the local test commands (phase 4b), the last two
 * taken only with `confirm: true`. Nothing reads the commands from the repository.
 */
export const VerificationSettingsPatch = z
  .strictObject({
    mode: z.boolean().optional(),
    outsideReviewers: z.array(OutsideToolName).max(50).optional(),
    reviewByClass: VerificationReviewByClass.optional(),
    localTests: VerificationLocalTestsInput.optional(),
    confirm: z.literal(true).optional(),
  })
  .refine(
    (p) =>
      p.mode !== undefined ||
      p.outsideReviewers !== undefined ||
      p.reviewByClass !== undefined ||
      p.localTests !== undefined,
    { message: "Nothing to change" },
  )
  .refine((p) => p.outsideReviewers === undefined || p.confirm === true, {
    message: "Outside review tools are confirmed with confirm: true",
    path: ["confirm"],
  })
  .refine((p) => p.localTests === undefined || p.confirm === true, {
    message: "Local test commands are confirmed with confirm: true",
    path: ["confirm"],
  });
export type VerificationSettingsPatch = z.infer<typeof VerificationSettingsPatch>;

/**
 * The Confirm tools list (`GET …/verification/projects/:id/outside-tools`, phase 3b): the tools
 * a person confirmed, and the tools seen on the project's recent pull requests (bot comment
 * authors and code scanning tools), to choose from.
 */
export const VerificationOutsideTools = z.object({
  confirmed: z.array(OutsideToolName).max(50),
  seen: z.array(z.string().min(1).max(100)).max(50),
});
export type VerificationOutsideTools = z.infer<typeof VerificationOutsideTools>;

/** A person's confirmation that an outside tool's finding was addressed (this computer only). */
export const VerificationFindingConfirm = z.strictObject({
  note: z.string().max(VERIFICATION_TEXT_MAX).default(""),
});
export type VerificationFindingConfirm = z.infer<typeof VerificationFindingConfirm>;

/**
 * What the PM strip's switch shows (`GET …/verification/projects/:id/settings`): the mode (a
 * person's choice, or on when nobody chose), whether it applies now (only in a software or dark
 * factory), and why it doesn't.
 */
export const VerificationModeView = z.object({
  projectId: Id,
  mode: z.boolean(),
  /** A person chose `mode`; false: it is the default (or a server before the default was on). */
  chosen: z.boolean().default(false),
  /** The mode applies now: on, and the project is a software or dark factory on GitHub. */
  active: z.boolean(),
  /** Why the switch can't apply now ("off while the project isn't a factory"); null otherwise. */
  blocked: z.string().nullable(),
  /** Why the record can't be used now; null when it can. */
  record: z.string().nullable(),
  /** The reviewer per change class as stored (phase 4b); empty: the factory's reviewer for all. */
  reviewByClass: VerificationReviewByClass.default({}),
  /** The confirmed local test commands (phase 4b); both null: local tests are off. */
  localTests: VerificationLocalTests.default({ test: null, testRelated: null, confirmedAt: null }),
});
export type VerificationModeView = z.infer<typeof VerificationModeView>;

/**
 * What the verification reviewer sends (`verification_submit_review`): the factory's
 * `ReviewVerdictSubmission`, plus findings with a cause each and lessons with a cause. Lessons
 * are cleaned as the factory's are, and recorded `listed`: phase 2 puts none into any brief.
 */
export const VerificationReviewSubmission = ReviewVerdictSubmission.extend({
  findings: z
    .array(
      z.object({
        cause: VerificationCause,
        path: z.string().min(1).max(1000).optional(),
        text: z.string().min(1).max(VERIFICATION_TEXT_MAX),
      }),
    )
    .max(20)
    .default([])
    .describe(
      "Each problem you found, with a cause (`defect`, `criterion_unmet`, `missing_tests`, `security_concern`, `docs_mismatch`, `vision` or `other`), the file it is in when there is one, and what is wrong (up to 500 characters).",
    ),
  lessons: z
    .array(z.object({ text: z.string(), cause: VerificationCause }))
    .default([])
    .describe(
      "Up to 3 general rules for this repository later work should know, each with the cause it prevents; not findings about this change alone.",
    ),
});
export type VerificationReviewSubmission = z.infer<typeof VerificationReviewSubmission>;

/** What **Start a new record** did (§6): where the old file went and what was imported. */
export const VerificationStartNewResult = z.object({
  movedTo: z.string().nullable(),
  importedLessons: z.int().nonnegative(),
  /** Open and filed proposals carried over (phase 5); 0 from a server before it. */
  importedProposals: z.int().nonnegative().default(0),
  /** Why nothing could be imported from the old file; null when it was read. */
  importProblem: z.string().nullable(),
});
export type VerificationStartNewResult = z.infer<typeof VerificationStartNewResult>;

/** `<home>/harden-verification.json`, written whole with `writeJsonAtomic`. */
export const VerificationSettingsFile = z.object({
  version: z.literal(1),
  projects: z.record(Id, VerificationProjectSettings).default({}),
});
export type VerificationSettingsFile = z.infer<typeof VerificationSettingsFile>;

/** The PM's `verify_pull_request` tool: verify one pull request now. */
export const VerifyPullRequestInput = z.object({
  number: z.int().positive(),
  reason: z.string().max(200).optional(),
});
export type VerifyPullRequestInput = z.infer<typeof VerifyPullRequestInput>;

/** The PM's `get_verification` tool: where one pull request's verification stands. */
export const GetVerificationInput = z.object({ number: z.int().positive() });
export type GetVerificationInput = z.infer<typeof GetVerificationInput>;

/**
 * Whether the record file can be used (§6): `ok`; `missing` (it was made in this home and is
 * gone); `unreadable`; `foreign` (it holds another program's tables); `newer` (a newer build made
 * it). Anything but `ok` starts no run until a person puts the file back or starts a new record.
 */
export const VerificationRecordState = z.enum(["ok", "missing", "unreadable", "foreign", "newer"]);
export type VerificationRecordState = z.infer<typeof VerificationRecordState>;

export const VerificationRecordStatus = z.object({
  state: VerificationRecordState,
  /** Why it can't be used and what to do; null when it is `ok`. */
  reason: z.string().nullable(),
});
export type VerificationRecordStatus = z.infer<typeof VerificationRecordStatus>;

/** `<home>/harden-verification-record.json`: says a record was made in this home, and which. */
export const VerificationRecordMarkerFile = z.object({
  version: z.literal(1),
  createdAt: Timestamp,
  /**
   * The id this home's record keeps in its own `meta` (`record_id`). A file whose id differs isn't
   * this home's record: it isn't opened, and nothing is imported from it after it is set aside. A
   * file with none at the record's own place is an adoption that stopped after writing this
   * marker, finished with this id; set aside, it is never imported from. Absent in a marker
   * written before ids existed; the next open adds it.
   */
  recordId: z.string().min(1).optional(),
});
export type VerificationRecordMarkerFile = z.infer<typeof VerificationRecordMarkerFile>;

const Rate = z.number().min(0).max(1).nullable();
const Ms = z.number().nonnegative().nullable();

/**
 * The measures of §3.3 over one window. A figure whose denominator is 0 is null ("no data"),
 * never 0. Percentiles are nearest-rank.
 */
export const VerificationMeasures = z.object({
  /** Pull requests finished in the window (last run ended passed, failed or needs_person, or merged). */
  finishedPrs: z.int().nonnegative(),
  /** Finished pull requests with a passed run that ended in the window. */
  verifiedPrs: z.int().nonnegative(),
  /** Finished PRs whose first run passed with no fix round ÷ finished PRs. */
  firstPassRate: Rate,
  /** First passed run's end − the PR's first run's start, over verified PRs. */
  timeToVerified: z.object({ medianMs: Ms, p90Ms: Ms }),
  /** Median of first failing check's end − its run's start, over runs started in the window. */
  timeToFirstFeedbackMs: Ms,
  /** Model cost of every run and fix round of the finished PRs ÷ verified PRs. */
  costPerVerifiedUsd: z.number().nonnegative().nullable(),
  /** Fix rounds per finished PR. `limitReached`: at the limit and not passed. */
  fixRounds: z.object({
    mean: z.number().nonnegative().nullable(),
    zero: z.int().nonnegative(),
    one: z.int().nonnegative(),
    twoOrMore: z.int().nonnegative(),
    limitReached: z.int().nonnegative(),
  }),
  /** Failed results, one per check per head. */
  failuresByCheck: z.partialRecord(VerificationCheckName, z.int().nonnegative()),
  failuresByCause: z.partialRecord(VerificationCause, z.int().nonnegative()),
  /** Reused ÷ (reused + executed) among `review`, `security` and `local_tests`. */
  reuseRate: Rate,
  /** Results marked flaky ÷ executed `ci` and `local_tests` results. */
  flakyRate: Rate,
  overrides: z.object({
    accept: z.int().nonnegative(),
    acknowledge: z.int().nonnegative(),
    merged_unverified: z.int().nonnegative(),
  }),
  escapes: z.object({
    /** Escapes recorded against pull requests merged in the window. */
    count: z.int().nonnegative(),
    /** Merges in the window of pull requests with a passed run. */
    verifiedMerges: z.int().nonnegative(),
    rate: z.number().nonnegative().nullable(),
    byCheck: z.partialRecord(
      z.union([VerificationCheckName, z.literal("unknown")]),
      z.int().nonnegative(),
    ),
  }),
  /** Durations of executed (not reused) results, slowest p90 first. */
  slowestChecks: z.array(
    z.object({
      check: VerificationCheckName,
      results: z.int().positive(),
      p50Ms: z.number().nonnegative(),
      p90Ms: z.number().nonnegative(),
    }),
  ),
});
export type VerificationMeasures = z.infer<typeof VerificationMeasures>;

// --- The Verification page (§3.5, phase 3) -----------------------------------------------------

/** The page's windows, in days. */
export const VerificationPageDays = z.union([z.literal(7), z.literal(30), z.literal(90)]);
export type VerificationPageDays = z.infer<typeof VerificationPageDays>;

/** One local day of the trend: the day's measures, null where nothing finished that day. */
export const VerificationTrendPoint = z.object({
  /** `YYYY-MM-DD`, local. */
  day: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  finishedPrs: z.int().nonnegative(),
  firstPassRate: Rate,
  timeToVerifiedMs: Ms,
  costPerVerifiedUsd: z.number().nonnegative().nullable(),
});
export type VerificationTrendPoint = z.infer<typeof VerificationTrendPoint>;

/** A pull request whose latest run hasn't finished, needs a person, failed or couldn't verify it. */
export const VerificationOpenItem = z.object({
  prNumber: z.int().positive(),
  runId: Id,
  headSha: z.string().min(1),
  state: z.enum(["running", "needs_person", "failed", "not_verified"]),
  /** Why it ended `not_verified`; null otherwise. */
  why: z.string().max(1000).nullable().default(null),
  /** The checks that failed on the run, with their causes. */
  failures: z
    .array(z.object({ check: VerificationCheckName, cause: VerificationCause.nullable() }))
    .max(20),
  fixRounds: z.int().nonnegative(),
  startedAt: Timestamp,
  finishedAt: Timestamp.nullable(),
  /** A person already accepted this head. */
  accepted: z.boolean(),
});
export type VerificationOpenItem = z.infer<typeof VerificationOpenItem>;

/** One cause's failures per day of the window (the top five causes of a project). */
export const VerificationCauseSeries = z.object({
  cause: VerificationCause,
  counts: z.array(z.int().nonnegative()),
});
export type VerificationCauseSeries = z.infer<typeof VerificationCauseSeries>;

/** One project's block of the page, from its records. */
export const VerificationProjectView = z.object({
  projectId: Id,
  /** The stored mode, and whether it applies now (`VerificationModeView`). */
  mode: z.boolean(),
  active: z.boolean(),
  measures: VerificationMeasures,
  series: z.array(VerificationTrendPoint),
  causes: z.array(VerificationCauseSeries).max(5),
  /** Runs started in the window. */
  runs: z.int().nonnegative(),
  open: z.array(VerificationOpenItem).max(100),
  /**
   * Pull requests in verification right now: each counted once when its latest run started and
   * hasn't ended (waiting on its reviewer or in a fix round included). Preflights and the
   * factory's runs aren't counted. Not capped like `open`. `VerificationActiveCount`'s count, for
   * this project alone.
   */
  inVerification: z.int().nonnegative().default(0),
  /** Confirmed escapes recorded in the window, newest first. */
  escapes: z.array(VerificationEscape).max(50),
  /** Fix-forward candidates waiting for a person's confirm or dismiss, newest first (phase 3b). */
  escapeCandidates: z.array(VerificationEscape).max(50).default([]),
  /** Process records in the window, by cause, most time lost first (phase 3b). */
  process: z.array(VerificationProcessRow).default([]),
  waiting: VerificationWaiting.default(emptyVerificationWaiting),
  caughtBefore: VerificationCaughtBefore.default(noCaught),
  ciDocsOnly: VerificationCiDocsOnly.default(noDocsOnly),
  /** The headline figures per change class, of verification's own runs (phase 3b). */
  classes: z.array(VerificationClassRow).default([]),
  /** The headline figures per origin: the factory's history and verification (phase 3b). */
  origins: z.array(VerificationOriginRow).default([]),
  outside: VerificationOutsideView.default(emptyVerificationOutside),
  /** Factory items whose pull request has no known head, so no run (§3.3). */
  factoryWithoutHead: z.int().nonnegative().default(0),
  /**
   * The project's open pull requests verified on their current head, in the order that avoids
   * predicted clashes (phase 4b, §3.1 "Merge order"). Advice only: nothing merges by itself.
   */
  mergeOrder: z.array(VerificationMergeOrderEntry).max(VERIFICATION_MERGE_ORDER_MAX).default([]),
  /** The project's latest releases, newest first (`harden-verification-track.ts`). */
  releases: z.array(VerificationReleaseView).max(30).default([]),
  /** When the releases were last read from GitHub and npm; null: not since the app started. */
  releasesReadAt: Timestamp.nullable().default(null),
  /** The latest nightly end-to-end runs, newest first, each run's newest attempt. */
  nightlies: z.array(VerificationNightly).max(30).default([]),
  /** Upstream sync pull requests: the open ones, and those that ended in the window. */
  syncs: z.array(VerificationSyncView).max(50).default([]),
  /** Every open pull request that isn't a sync, and those read that ended in the window. */
  prs: z.array(VerificationPrHead).max(600).default([]),
});
export type VerificationProjectView = z.infer<typeof VerificationProjectView>;

/** `GET /api/harden/dashboard/verification/?days=`: every project with records, and all of them. */
export const VerificationPage = z.object({
  days: VerificationPageDays,
  /** The window's days, oldest first; every series has one point per day. */
  range: z.array(z.string()),
  generatedAt: Timestamp,
  /** Why the record can't be used now; null when it can. */
  record: z.string().nullable(),
  all: z.object({
    measures: VerificationMeasures,
    series: z.array(VerificationTrendPoint),
    waiting: VerificationWaiting.default(emptyVerificationWaiting),
    caughtBefore: VerificationCaughtBefore.default(noCaught),
    ciDocsOnly: VerificationCiDocsOnly.default(noDocsOnly),
    origins: z.array(VerificationOriginRow).default([]),
  }),
  projects: z.array(VerificationProjectView),
  /**
   * Upstream events the factory intake couldn't read (a newer shape) and moved past (phase 3b):
   * counted and named so a gap in the factory's history shows.
   */
  intakeSkipped: z.int().nonnegative().default(0),
});
export type VerificationPage = z.infer<typeof VerificationPage>;

/** `GET …/projects/:id/prs/:n`: a pull request's runs, each with its checks and fix rounds. */
export const VerificationPrRuns = z.object({
  projectId: Id,
  prNumber: z.int().positive(),
  runs: z.array(
    z.object({
      run: VerificationRun,
      checks: z.array(VerificationCheckResult),
      fixes: z.array(VerificationFixRound),
    }),
  ),
  overrides: z.array(VerificationOverride),
  escapes: z.array(VerificationEscape),
  /**
   * Preflights of the session that opened the pull request, before its first run (phase 3b):
   * stage 0 on its branch before the pull request existed.
   */
  preflights: z
    .array(z.object({ run: VerificationRun, checks: z.array(VerificationCheckResult) }))
    .default([]),
  /** Who allowed it over the size limit, why and up to which size, oldest first. */
  sizeAllowances: z.array(VerificationSizeAllowance).default([]),
});
export type VerificationPrRuns = z.infer<typeof VerificationPrRuns>;

/** `POST …/accept` (this computer only): a person accepts a head that didn't pass, with why. */
export const VerificationAcceptRequest = z.strictObject({
  projectId: Id,
  prNumber: z.int().positive(),
  headSha: z.string().min(7).max(64),
  reason: z.string().trim().min(1).max(VERIFICATION_TEXT_MAX),
});
export type VerificationAcceptRequest = z.infer<typeof VerificationAcceptRequest>;

/** `POST …/escapes`: a person records a problem found after a verified pull request merged. */
export const VerificationEscapeRequest = z.strictObject({
  projectId: Id,
  prNumber: z.int().positive(),
  shouldHaveCaught: z.union([VerificationCheckName, z.literal("unknown")]).default("unknown"),
  cause: VerificationCause.default("other"),
  note: z.string().trim().min(1).max(VERIFICATION_TEXT_MAX),
});
export type VerificationEscapeRequest = z.infer<typeof VerificationEscapeRequest>;

/** `POST …/projects/:id/prs/:n/verify`: what `verify_pull_request` answers. */
export const VerificationVerifyResult = z.object({
  kind: z.enum(["started", "joined", "factory", "refused"]),
  text: z.string(),
});
export type VerificationVerifyResult = z.infer<typeof VerificationVerifyResult>;

/**
 * `GET …/verification/active-count`: the sidebar's Verification badge. Pull requests across all
 * projects whose latest run is still running, each counted once (preflights don't count), plus
 * the releases and the upstream syncs that are running. `active` is all of them together.
 */
export const VerificationActiveCount = z.object({
  active: z.int().nonnegative(),
  releases: z.int().nonnegative().default(0),
  syncs: z.int().nonnegative().default(0),
});
export type VerificationActiveCount = z.infer<typeof VerificationActiveCount>;
