import { z } from "zod";
import { Id, ProviderId, Timestamp } from "./common";
import { FactoryItemStage, MergeCheckName, MergeCheckState, ReviewVerdict } from "./factory-api";
import { LESSON_MAX } from "./factory-lessons";
import { ActedForOwner } from "./harden-owner-grants";
import { VerificationAudit } from "./harden-verification-audit";
import { VerificationCause } from "./harden-verification-cause";
import { VerificationProcessEvent } from "./harden-verification-process";
import { VerificationProposal } from "./harden-verification-proposal";
import { VerificationGlobalLesson, VerificationSharedDelivery } from "./harden-verification-shared";
import { VerificationSizeAllowance } from "./harden-verification-size";
import {
  VerificationHeadChecks,
  VerificationNightly,
  VerificationRelease,
  VerificationReleaseRemoved,
} from "./harden-verification-track";

export * from "./harden-verification-audit";
export * from "./harden-verification-cause";
export * from "./harden-verification-process";
export * from "./harden-verification-proposal";
export * from "./harden-verification-shared";
export * from "./harden-verification-size";
export * from "./harden-verification-track";

/**
 * Verification records (`docs/codeharden-verification-design.md` §3.3, §4): append-only facts
 * about how a pull request made outside the factory was verified, kept in the fork's own file
 * `<home>/harden-verification.db` (§6), never in upstream's event log. One record per fact,
 * never updated or deleted; the current state of runs, checks and lessons is a projection of
 * them.
 */

/** Longest free text stored in a record field (a check's detail, a reason, a note). */
export const VERIFICATION_TEXT_MAX = 500;

/** Most names a flaky result lists. */
export const VERIFICATION_FLAKY_ITEMS_MAX = 20;

/** Most folders a run keeps in `areas`; a change across more records none (null). */
export const VERIFICATION_RUN_AREAS_MAX = 100;

/** A check verification runs: the factory's merge checks plus the optional local tests. */
export const VerificationCheckName = z.enum([...MergeCheckName.options, "local_tests"]);
export type VerificationCheckName = z.infer<typeof VerificationCheckName>;

/** The stage a check runs in (§3.2): 0 code, 1 CI and audit, 2 the review, 3 the full run. */
export const VerificationStage = z.union([z.literal(0), z.literal(1), z.literal(2), z.literal(3)]);
export type VerificationStage = z.infer<typeof VerificationStage>;

/** Who decided a check's result. */
export const VerificationActor = z.object({
  kind: z.enum(["code", "ci", "model", "person"]),
  provider: ProviderId.optional(),
  model: z.string().min(1).optional(),
  sessionId: Id.optional(),
  /** The reviewer ran on another provider than the one that wrote the change. */
  crossProvider: z.boolean().optional(),
});
export type VerificationActor = z.infer<typeof VerificationActor>;

/**
 * A run's state (§3.1): `running`, then `passed`, `failed`, `needs_person`, `not_verified` (no CI
 * reported or no provider could review, so nothing judged the change), `superseded` (a new head),
 * `abandoned` (closed or merged first) or `error` (a port failed three times).
 */
export const VerificationRunState = z.enum([
  "running",
  "passed",
  "failed",
  "needs_person",
  "not_verified",
  "superseded",
  "abandoned",
  "error",
]);
export type VerificationRunState = z.infer<typeof VerificationRunState>;

/**
 * Whose work a row describes (§3.3): `verification` (this service's own runs) or `factory` (read
 * from the factory's history, phase 3). Rows stored before phase 2 have none and read as
 * `verification`.
 */
export const VerificationOrigin = z.enum(["verification", "factory"]);
export type VerificationOrigin = z.infer<typeof VerificationOrigin>;

/**
 * A change's class, decided by code from the diff alone (§3.1, "Review effort by change
 * class"): `sensitive` first, then `docs_only`, `small`, `ordinary`.
 */
export const VerificationChangeClass = z.enum(["docs_only", "small", "ordinary", "sensitive"]);
export type VerificationChangeClass = z.infer<typeof VerificationChangeClass>;

/** The reviewer a run used: its provider, model and reasoning effort (null: the default). */
export const VerificationReviewerUsed = z.object({
  provider: ProviderId,
  model: z.string().min(1).nullable(),
  effort: z.string().min(1).nullable(),
});
export type VerificationReviewerUsed = z.infer<typeof VerificationReviewerUsed>;

/**
 * Why a run started. `alert` (phase 2b): a high or critical code scanning alert after a `passed`
 * run on the same head; its `run.started` supersedes that run (§3.1, "Fix rounds"). `preflight`
 * (phase 2b): stage 0 on a session's branch before its pull request exists (§3.1, "Preflight").
 * `factory` (phase 3b): a run read from the factory's history, one per head of a factory item's
 * pull request (§3.3, "The factory's work"). `retry`: the same head again by itself, after a run
 * that ended `error` or a review no provider could take (then `requestedBy` is the first run's).
 */
export const VerificationTrigger = z.enum([
  "mode",
  "request",
  "push",
  "full",
  "retry",
  "alert",
  "preflight",
  "factory",
]);
export type VerificationTrigger = z.infer<typeof VerificationTrigger>;

/** Where outside review tools' findings are read from (phase 2b): review threads, code scanning. */
export const VerificationOutsideSource = z.enum(["review_threads", "code_scanning"]);
export type VerificationOutsideSource = z.infer<typeof VerificationOutsideSource>;

const runFields = z.object({
  id: Id,
  projectId: Id,
  origin: VerificationOrigin.default("verification"),
  /** Null only for a preflight: its pull request doesn't exist yet. */
  prNumber: z.int().positive().nullable(),
  /** Null only for a preflight: there may be no commit yet. */
  headSha: z.string().min(1).nullable(),
  /**
   * A preflight's key: sha256 of what would be pushed (§3.1, "Preflight"); null on every other
   * run, and on a preflight that couldn't read the change.
   */
  changeKey: z.string().min(1).nullable().default(null),
  /** The change's own diff key (unchanged by merging the default branch in); null: unknown. */
  diffKey: z.string().min(1).nullable(),
  trigger: VerificationTrigger,
  /**
   * Why a run ended `error` when that is known: a preflight that couldn't run records
   * `provider_unavailable` or `github_error` here. Null otherwise.
   */
  cause: VerificationCause.nullable().default(null),
  requestedBy: z.object({
    kind: z.enum(["mode", "pm", "person", "session", "factory"]),
    sessionId: Id.optional(),
  }),
  /** `origin: factory` only: the factory item the run was read from. */
  factoryItemId: Id.nullable().default(null),
  /** `origin: factory` only: the item's stage when the row was written (§3.3's table). */
  factoryStage: FactoryItemStage.nullable().default(null),
  /** `origin: factory` only: the upstream event log's `seq` that made the row, for tracing. */
  sourceSeq: z.int().positive().nullable().default(null),
  /**
   * Whether the push that brought this head changed documentation only (`docsOnly` over the
   * compare from the previous run's head); null for a first head, when it couldn't be read, and
   * on factory runs. Read for "CI on docs-only pushes" (§3.3).
   */
  pushDocsOnly: z.boolean().nullable().default(null),
  /** The change's class (§3.1); null on rows stored before phase 2. */
  changeClass: VerificationChangeClass.nullable().default(null),
  /**
   * The folders (at most three levels) of the files the pull request changes, at most
   * `VERIFICATION_RUN_AREAS_MAX`, for measuring a lesson in its area (§3.4, step 4). Null: not
   * known (a preflight, a run stored before phase 5, a change with more folders than are kept).
   */
  areas: z
    .array(z.string().min(1).max(300))
    .max(VERIFICATION_RUN_AREAS_MAX)
    .nullable()
    .default(null),
  /** The reviewer it used; null before one started, and on rows stored before phase 2. */
  reviewerUsed: VerificationReviewerUsed.nullable().default(null),
  /**
   * An outside pull request (it failed the ownership test): reviewed read-only, only in a
   * sandbox. Recorded so a restart never resumes it as an ordinary run.
   */
  outside: z.boolean().default(false),
  /**
   * Outside review sources (phase 2b) that couldn't be read on the run's last step, so its
   * judgement didn't include them: `review_threads` (the tools' review comments) or
   * `code_scanning` (the alerts). Each is read on its own, so one failing never hides the other.
   * Empty when both were read, on a preflight, and on rows stored before.
   */
  outsideUnread: z.array(VerificationOutsideSource).default([]),
  /** The session that opened the pull request and how it was started, when known. */
  prSession: z.object({
    sessionId: Id.nullable(),
    startedBy: z.string().min(1).nullable(),
  }),
  /**
   * A full run: nothing reused. True when a run starts; its `run.finished` says false when it
   * reused a stored review (phase 4, §3.2), and every other check still ran on its head.
   */
  full: z.boolean(),
  previousRunId: Id.nullable(),
  state: VerificationRunState,
  startedAt: Timestamp,
  finishedAt: Timestamp.nullable(),
});

/**
 * A preflight, and only a preflight, has no pull request and no head (both null); it never ends
 * `needs_person` or `superseded`. Every other run has both and no `changeKey`.
 */
function runShape(
  run: {
    trigger: VerificationTrigger;
    prNumber: number | null;
    headSha: string | null;
    changeKey: string | null;
    state: VerificationRunState;
  },
  ctx: z.RefinementCtx,
): void {
  const preflight = run.trigger === "preflight";
  const issue = (path: string, message: string) =>
    ctx.addIssue({ code: "custom", path: [path], message });
  if (preflight !== (run.prNumber === null)) {
    issue("prNumber", "Only a preflight run has no pull request");
  }
  if (preflight !== (run.headSha === null)) issue("headSha", "Only a preflight run has no head");
  if (!preflight && run.changeKey !== null) issue("changeKey", "Only a preflight has a changeKey");
  const onlyOfPr = ["needs_person", "not_verified", "superseded"].includes(run.state);
  if (preflight && onlyOfPr) {
    issue("state", "A preflight ends passed, failed or error");
  }
}

/** One verification of one head of a pull request, or a preflight before it exists. */
export const VerificationRun = runFields.superRefine(runShape);
export type VerificationRun = z.infer<typeof VerificationRun>;

/** A result reused from an earlier run with the same input key. */
export const VerificationReuse = z.object({ fromRunId: Id, inputKey: z.string().min(1) });
export type VerificationReuse = z.infer<typeof VerificationReuse>;

/** One check's result on one head; a preflight run's checks have no pull request or head (null). */
export const VerificationCheckResult = z
  .object({
    id: Id,
    runId: Id,
    projectId: Id,
    prNumber: z.int().positive().nullable(),
    headSha: z.string().min(1).nullable(),
    check: VerificationCheckName,
    stage: VerificationStage,
    state: MergeCheckState,
    /** A failure that needs a person rather than a fix. */
    escalate: z.boolean(),
    detail: z.string().max(VERIFICATION_TEXT_MAX),
    cause: VerificationCause.nullable(),
    startedAt: Timestamp,
    finishedAt: Timestamp,
    durationMs: z.int().nonnegative(),
    /** The duration is the time between two of the factory's events (`origin: factory`). */
    durationApproximate: z.boolean().default(false),
    /** `origin: factory` only: the upstream event log's `seq` that made the row. */
    sourceSeq: z.int().positive().nullable().default(null),
    /** Model cost of the check (the reviewer's session), from the usage ledger; null: none or unknown. */
    costUsd: z.number().nonnegative().nullable(),
    tokens: z.int().nonnegative().nullable(),
    /** What the result depends on (§3.2); empty when the check is never reused. */
    inputKey: z.string(),
    checkVersion: z.int().nonnegative(),
    reused: VerificationReuse.nullable(),
    /** Passed only on a retry. */
    flaky: z.boolean(),
    flakyItems: z.array(z.string().min(1)).max(VERIFICATION_FLAKY_ITEMS_MAX),
    /** Why the audit was skipped (`security` only); null otherwise. */
    auditSkipped: z.string().max(VERIFICATION_TEXT_MAX).nullable(),
    actor: VerificationActor,
  })
  .superRefine((check, ctx) => {
    // A preflight's check has neither; every other check has both.
    if ((check.prNumber === null) !== (check.headSha === null)) {
      ctx.addIssue({
        code: "custom",
        path: ["headSha"],
        message: "A check without a pull request (a preflight's) has no head either",
      });
    }
  });
export type VerificationCheckResult = z.infer<typeof VerificationCheckResult>;

/** Who or what made a fix round's change. */
export const VerificationFixer = z.object({
  kind: z.enum(["owning_session", "fixer_session", "person", "none"]),
  sessionId: Id.optional(),
  provider: ProviderId.optional(),
  model: z.string().min(1).optional(),
});
export type VerificationFixer = z.infer<typeof VerificationFixer>;

/**
 * What an update ("bring up to date", phase 4b) answers: the merge into the base branch after
 * which a verified pull request conflicted, the head it conflicted at, and which attempt this is
 * for that merge (two sessions' attempts, then a person's).
 */
export const VerificationUpdate = z.object({
  /** The pull request whose merge made this one conflict. */
  mergedPr: z.int().positive(),
  mergeSha: z.string().min(1),
  /** The base branch it merged into (the default branch). */
  base: z.string().min(1),
  /** The head that conflicted when the update was asked for. */
  fromHead: z.string().min(1),
  attempt: z.int().positive(),
});
export type VerificationUpdate = z.infer<typeof VerificationUpdate>;

/** One fix round: the failures it carried, who fixed them and what turned green. */
export const VerificationFixRound = z
  .object({
    id: Id,
    runId: Id,
    origin: VerificationOrigin.default("verification"),
    prNumber: z.int().positive(),
    /** 1-based, counted across the pull request's heads; null for an update (no round used). */
    round: z.int().positive().nullable(),
    /** `fix`: a fix round; `update`: bringing a verified pull request up to date (phase 4). */
    kind: z.enum(["fix", "update"]).default("fix"),
    failures: z.array(
      z.object({ check: VerificationCheckName, cause: VerificationCause.nullable() }),
    ),
    /**
     * Outside review tools' findings the round carried (phase 2b), by id: the fixer hears of them
     * by tool, path, line, rule id and link, never by their text. Empty on rows stored before.
     */
    findings: z.array(Id).default([]),
    fixer: VerificationFixer,
    startedAt: Timestamp,
    finishedAt: Timestamp.nullable(),
    /**
     * How the round ended. `not_sent`: the owning session refused its message, so the round was
     * released and doesn't count against `maxFixAttempts` (a fixer that fails to start records no
     * round at all).
     */
    outcome: z.enum(["pushed", "no_change", "gave_up", "stopped", "not_sent"]).nullable(),
    newHead: z.string().min(1).nullable(),
    turnedGreen: z.array(VerificationCheckName),
    costUsd: z.number().nonnegative().nullable(),
    /** `origin: factory` only: the upstream event log's `seq` that made the row. */
    sourceSeq: z.int().positive().nullable().default(null),
    /** `kind: update` only: the merge it answers (phase 4b); null on a fix round. */
    update: VerificationUpdate.nullable().default(null),
  })
  .superRefine((f, ctx) => {
    if ((f.kind === "update") !== (f.update !== null)) {
      ctx.addIssue({
        code: "custom",
        path: ["update"],
        message: "An update, and only an update, names the merge it answers",
      });
    }
    if (f.kind === "update" && f.round !== null) {
      ctx.addIssue({ code: "custom", path: ["round"], message: "An update uses no fix round" });
    }
  });
export type VerificationFixRound = z.infer<typeof VerificationFixRound>;

/** A person's accept, a Dashboard merge's acknowledgement, or a merge that wasn't verified. */
export const VerificationOverride = z.object({
  id: Id,
  projectId: Id,
  origin: VerificationOrigin.default("verification"),
  prNumber: z.int().positive(),
  headSha: z.string().min(1),
  kind: z.enum(["accept", "acknowledge", "merged_unverified"]),
  checks: z.array(VerificationCheckName),
  reason: z.string().max(VERIFICATION_TEXT_MAX),
  /**
   * `merged_unverified` only: a manager merged it for the owner although verification couldn't
   * finish (`merge_pull_request`), with the owner's words behind it. Absent: anyone else's merge.
   */
  through: ActedForOwner.optional(),
  at: Timestamp,
});
export type VerificationOverride = z.infer<typeof VerificationOverride>;

/**
 * Where an escape came from: a revert, a trusted author's `regression` issue, a person on the
 * page, a factory spot-check's "Found a problem" (`spot_check`), or a later pull request that
 * says it fixes this one (`fix_forward`, a candidate until a person confirms it).
 */
export const VerificationEscapeSource = z.enum([
  "revert",
  "issue",
  "person",
  "spot_check",
  "fix_forward",
]);
export type VerificationEscapeSource = z.infer<typeof VerificationEscapeSource>;

/**
 * A problem found after a verified pull request merged (§3.3, "Escapes"). Only a `confirmed` one
 * counts; a fix-forward starts as a `candidate`, which a person confirms or dismisses
 * (`escape.changed`, carrying it whole). Rows stored before phase 3b read as `confirmed`.
 */
export const VerificationEscape = z
  .object({
    id: Id,
    projectId: Id,
    origin: VerificationOrigin.default("verification"),
    prNumber: z.int().positive(),
    mergeSha: z.string().min(1),
    source: VerificationEscapeSource,
    /** The reverting or fixing pull request's, or the issue's, number. */
    ref: z.int().positive().nullable(),
    state: z.enum(["confirmed", "candidate", "dismissed"]).default("confirmed"),
    shouldHaveCaught: z.union([VerificationCheckName, z.literal("unknown")]),
    cause: VerificationCause,
    note: z.string().max(VERIFICATION_TEXT_MAX),
    /** Why a person dismissed a candidate; null otherwise. */
    dismissedReason: z.string().max(VERIFICATION_TEXT_MAX).nullable().default(null),
    at: Timestamp,
  })
  .superRefine((e, ctx) => {
    if (e.state !== "confirmed" && e.source !== "fix_forward") {
      ctx.addIssue({
        code: "custom",
        path: ["state"],
        message: "Only a fix-forward escape is a candidate or dismissed",
      });
    }
    if ((e.dismissedReason !== null) !== (e.state === "dismissed")) {
      ctx.addIssue({
        code: "custom",
        path: ["dismissedReason"],
        message: "A dismissed escape, and only one, has a reason",
      });
    }
  });
export type VerificationEscape = z.infer<typeof VerificationEscape>;

/**
 * Where a verification lesson stands (§3.4). Only `in_briefs` and `restored` reach a brief or a
 * system prompt. `in_repository` (phase 5): its `AGENTS.md` line merged, so the repository
 * carries it. `forgotten_in_factory`: a copy of a factory lesson a person forgot on the page.
 */
export const VerificationLessonState = z.enum([
  "listed",
  "in_briefs",
  "retired",
  "restored",
  "replaced_by_check",
  "in_repository",
  "forgotten_in_factory",
]);
export type VerificationLessonState = z.infer<typeof VerificationLessonState>;

/**
 * A lesson a verification reviewer submitted, with its cause and area, or (phase 3b, `origin:
 * factory`) a factory lesson read from its history: the factory's carry no cause or run, so
 * those are null there, and a lesson forgotten in the factory reads `forgotten_in_factory`.
 */
export const VerificationLesson = z
  .object({
    id: Id,
    projectId: Id,
    origin: VerificationOrigin.default("verification"),
    text: z.string().min(1).max(LESSON_MAX),
    /** `lessonKey(text)`. */
    key: z.string().min(1),
    /** Required for `origin: verification`; null for a factory lesson. */
    cause: VerificationCause.nullable(),
    /** The longest common folder of the paths it concerns (at most three levels); null: none. */
    area: z.string().min(1).nullable(),
    /** Required for `origin: verification`; null for a factory lesson. */
    runId: Id.nullable(),
    /** Required for `origin: verification`; null for a factory lesson without a pull request. */
    prNumber: z.int().positive().nullable(),
    reviewerProvider: ProviderId.nullable(),
    times: z.int().positive(),
    state: VerificationLessonState,
    createdAt: Timestamp,
    lastSeenAt: Timestamp,
    changedAt: Timestamp.nullable(),
    replacedBy: z.object({ issue: z.int().positive(), pr: z.int().positive() }).nullable(),
    /** The set-aside record file a **Start a new record** imported it from; null otherwise. */
    importedFrom: z.string().min(1).max(300).nullable().default(null),
  })
  .superRefine((l, ctx) => {
    if (l.origin !== "verification") return;
    for (const field of ["cause", "runId", "prNumber"] as const) {
      if (l[field] === null) {
        ctx.addIssue({
          code: "custom",
          path: [field],
          message: "A verification lesson has a cause, a run and a pull request",
        });
      }
    }
  });
export type VerificationLesson = z.infer<typeof VerificationLesson>;

/**
 * Something a reviewer found on a head (§4): the verification reviewer's own (`source:
 * reviewer`), or a confirmed outside review tool's comment or code scanning alert (`source:
 * outside_review`, phase 2b). A reviewer's `text` is our own reviewer's and goes to the fixer, as
 * the factory passes its reviewer's findings; an outside tool's `text` is data, stored and shown,
 * never put into a prompt. Its state changes are `finding.changed` rows carrying it whole.
 */
export const VerificationFinding = z
  .object({
    id: Id,
    projectId: Id,
    origin: VerificationOrigin.default("verification"),
    prNumber: z.int().positive(),
    runId: Id.nullable(),
    headSha: z.string().min(1),
    source: z.enum(["reviewer", "outside_review"]),
    tool: z.string().min(1).max(200).nullable(),
    ruleId: z.string().min(1).max(200).nullable(),
    severity: z.string().min(1).max(50).nullable(),
    cause: VerificationCause,
    path: z.string().min(1).max(1000).nullable(),
    lines: z.object({ start: z.int().positive(), end: z.int().positive() }).nullable(),
    text: z.string().max(VERIFICATION_TEXT_MAX),
    url: z.string().min(1).max(2000).nullable(),
    state: z.enum(["open", "possibly_addressed", "addressed", "dismissed", "listed_for_person"]),
    /** The later commit whose change touched the lines it names (`possibly_addressed`). */
    touchedBy: z
      .object({ headSha: z.string().min(1) })
      .nullable()
      .default(null),
    /** What confirmed it was addressed; set only with `addressed`. */
    confirmedBy: z.enum(["thread_resolved", "alert_fixed", "person"]).nullable().default(null),
    /** GitHub's dismissal reason of an alert (`dismissed`); never counted as a correction. */
    dismissedReason: z.string().max(VERIFICATION_TEXT_MAX).nullable().default(null),
    /**
     * When a report naming it reached a project manager (an outside finding listed for a person);
     * null: nobody was told yet. Kept apart from `runId`, which says which run's head it is on: a
     * finding no run owns, or one a failed report left out, is still told once.
     */
    reportedAt: Timestamp.nullable().default(null),
    at: Timestamp,
  })
  .superRefine((f, ctx) => {
    if (f.confirmedBy !== null && f.state !== "addressed") {
      ctx.addIssue({
        code: "custom",
        path: ["confirmedBy"],
        message: "Only an addressed finding says what confirmed it",
      });
    }
    if (f.dismissedReason !== null && f.state !== "dismissed") {
      ctx.addIssue({
        code: "custom",
        path: ["dismissedReason"],
        message: "Only a dismissed finding has a dismissal reason",
      });
    }
  });
export type VerificationFinding = z.infer<typeof VerificationFinding>;

/** Most delta reviews in a row before a whole review is due again (§3.2, "Reuse: the exact rule"). */
export const VERIFICATION_MAX_DELTA_CHAIN = 2;

/**
 * `review.recorded` (phase 4): our own reviewer's verdict, stored for the head it was asked
 * about, so a later run can reuse it when nothing it judged changed (§3.2, "Reuse: the exact
 * rule"): the same `diffKey` and the same `settingsKey`, or, for a head that descends from this
 * one, as the base of a delta review. `scope: delta` covered only the commits from `deltaFrom` to
 * `headSha`, with the earlier verdict in its brief; `chain` counts delta reviews in a row (0 for a
 * whole review).
 */
export const VerificationReview = z
  .object({
    id: Id,
    projectId: Id,
    runId: Id,
    prNumber: z.int().positive(),
    headSha: z.string().min(1),
    /** The pull request's diff key at this head; null: unknown, so never reused by key. */
    diffKey: z.string().min(1).nullable(),
    /** What the review's result depends on: sha256 over the check, its version, settings, diff. */
    inputKey: z.string().min(1),
    /**
     * What the review judged besides the diff and the settings it ran under (outside or not, the
     * reviewer's tuning, the base branch, the title and description); a change means a new review.
     */
    settingsKey: z.string().min(1),
    scope: z.enum(["whole", "delta"]),
    deltaFrom: z.string().min(1).nullable(),
    chain: z.int().min(0).max(VERIFICATION_MAX_DELTA_CHAIN),
    verdict: ReviewVerdict,
    reviewer: VerificationReviewerUsed.nullable(),
    at: Timestamp,
  })
  .superRefine((r, ctx) => {
    const delta = r.scope === "delta";
    if (delta !== (r.deltaFrom !== null) || delta !== r.chain > 0) {
      ctx.addIssue({
        code: "custom",
        path: ["scope"],
        message:
          "A delta review names the head it extends and counts at least 1; a whole review neither",
      });
    }
  });
export type VerificationReview = z.infer<typeof VerificationReview>;

/** `flaky.recorded`: a check that passed only on a retry, and what was flaky. */
export const VerificationFlaky = z.object({
  check: VerificationCheckName,
  items: z.array(z.string().min(1)).max(VERIFICATION_FLAKY_ITEMS_MAX),
  runId: Id,
});
export type VerificationFlaky = z.infer<typeof VerificationFlaky>;

/**
 * `mode.changed`: verification mode was switched for the project. It is always a person's choice;
 * `through` names the manager that made the change on the owner's words.
 */
export const VerificationModeChange = z.object({
  mode: z.boolean(),
  by: z.literal("person"),
  through: ActedForOwner.optional(),
});
export type VerificationModeChange = z.infer<typeof VerificationModeChange>;

const record = <K extends string, P extends z.ZodType>(kind: K, payload: P) =>
  z.object({
    /** The record's place in the file, from 1; given by the store when it is appended. */
    seq: z.int().positive(),
    at: Timestamp,
    projectId: Id,
    kind: z.literal(kind),
    payload,
  });

/** A run as it starts: `running`, not finished. */
export const VerificationRunStarted = runFields
  .extend({ state: z.literal("running"), finishedAt: z.null() })
  .superRefine(runShape);
export type VerificationRunStarted = z.infer<typeof VerificationRunStarted>;

/** A run as it ends: any state but `running`, with its end time. */
export const VerificationRunFinished = runFields
  .extend({ state: VerificationRunState.exclude(["running"]), finishedAt: Timestamp })
  .superRefine(runShape);
export type VerificationRunFinished = z.infer<typeof VerificationRunFinished>;

/**
 * One fact, as stored. `run.started` carries the run as it started; `run.finished` the run as
 * it ended; `fix.started` and `fix.finished` the round at that moment; `lesson.recorded` and
 * `lesson.changed` the lesson as it now is. A payload that names a project names the record's.
 */
export const VerificationRecord = z
  .discriminatedUnion("kind", [
    record("run.started", VerificationRunStarted),
    record("check.finished", VerificationCheckResult),
    record("run.finished", VerificationRunFinished),
    record("fix.started", VerificationFixRound),
    record("fix.finished", VerificationFixRound),
    record("override.recorded", VerificationOverride),
    record("escape.recorded", VerificationEscape),
    record("escape.changed", VerificationEscape),
    record("process.recorded", VerificationProcessEvent),
    record("flaky.recorded", VerificationFlaky),
    record("lesson.recorded", VerificationLesson),
    record("lesson.changed", VerificationLesson),
    record("mode.changed", VerificationModeChange),
    record("finding.recorded", VerificationFinding),
    record("finding.changed", VerificationFinding),
    record("proposal.recorded", VerificationProposal),
    record("proposal.changed", VerificationProposal),
    record("review.recorded", VerificationReview),
    // Phase 4b: an audit's result on a head, with its input key, for audit reuse.
    record("audit.recorded", VerificationAudit),
    // Someone let one pull request go over the size limit: who, why and up to which size.
    record("size.allowed", VerificationSizeAllowance),
    // Phase 6: a global lesson is filed under its source project; a delivery under the project
    // whose PM got it.
    record("global_lesson.recorded", VerificationGlobalLesson),
    record("global_lesson.changed", VerificationGlobalLesson),
    record("shared_check.delivered", VerificationSharedDelivery),
    // What GitHub reported on a head, a release and a nightly run: each as it now is, whole, and
    // appended only when it changed (the newest one of a head, a tag or a run's attempt stands).
    record("head_checks.recorded", VerificationHeadChecks),
    record("release.recorded", VerificationRelease),
    // GitHub no longer lists the release's tag: it leaves the page.
    record("release.removed", VerificationReleaseRemoved),
    record("nightly.recorded", VerificationNightly),
  ])
  .superRefine((value, ctx) => {
    const payload = value.payload as { projectId?: unknown };
    if ("projectId" in payload && payload.projectId !== value.projectId) {
      ctx.addIssue({
        code: "custom",
        path: ["payload", "projectId"],
        message: "The payload's project must be the record's project",
      });
    }
    if (
      (value.kind === "global_lesson.recorded" || value.kind === "global_lesson.changed") &&
      value.payload.source.projectId !== value.projectId
    ) {
      ctx.addIssue({
        code: "custom",
        path: ["payload", "source", "projectId"],
        message: "A global lesson is filed under its source project",
      });
    }
  });
export type VerificationRecord = z.infer<typeof VerificationRecord>;

/** The record kinds. */
export type VerificationRecordKind = VerificationRecord["kind"];

/** A record before the store gives it its `seq`. */
export type VerificationRecordInput = VerificationRecord extends infer R
  ? R extends VerificationRecord
    ? Omit<R, "seq">
    : never
  : never;
