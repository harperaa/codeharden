import { z } from "zod";
import { Id, ProviderId, Timestamp } from "./common";
import { MergeCheckName, MergeCheckState } from "./factory-api";
import { LESSON_MAX } from "./factory-lessons";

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

/** A check verification runs: the factory's merge checks plus the optional local tests. */
export const VerificationCheckName = z.enum([...MergeCheckName.options, "local_tests"]);
export type VerificationCheckName = z.infer<typeof VerificationCheckName>;

/** The stage a check runs in (§3.2): 0 code, 1 CI and audit, 2 the review, 3 the full run. */
export const VerificationStage = z.union([z.literal(0), z.literal(1), z.literal(2), z.literal(3)]);
export type VerificationStage = z.infer<typeof VerificationStage>;

/** Why a check failed (§3.3), set by code wherever code can tell. */
export const VerificationCause = z.enum([
  "protected_path",
  "oversize",
  "missing_test_results",
  "missing_ui_evidence",
  "type_error",
  "lint",
  "test_failure",
  "build",
  "ci_other",
  "ci_not_started",
  "criterion_unmet",
  "vision",
  "missing_tests",
  "security_concern",
  "vulnerable_dependency",
  "defect",
  "docs_mismatch",
  "reviewer_stalled",
  "provider_unavailable",
  "github_error",
  "conflict",
  "ci_stuck",
  "ci_unconfirmed",
  "no_safe_place",
  "other",
]);
export type VerificationCause = z.infer<typeof VerificationCause>;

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
 * A run's state (§3.1): `running`, then `passed`, `failed`, `needs_person`, `superseded` (a new
 * head), `abandoned` (closed or merged first) or `error` (a port failed three times).
 */
export const VerificationRunState = z.enum([
  "running",
  "passed",
  "failed",
  "needs_person",
  "superseded",
  "abandoned",
  "error",
]);
export type VerificationRunState = z.infer<typeof VerificationRunState>;

/** One verification of one head of a pull request. */
export const VerificationRun = z.object({
  id: Id,
  projectId: Id,
  prNumber: z.int().positive(),
  headSha: z.string().min(1),
  /** The change's own diff key (unchanged by merging the default branch in); null: unknown. */
  diffKey: z.string().min(1).nullable(),
  trigger: z.enum(["mode", "request", "push", "full", "retry"]),
  requestedBy: z.object({
    kind: z.enum(["mode", "pm", "person"]),
    sessionId: Id.optional(),
  }),
  /** The session that opened the pull request and how it was started, when known. */
  prSession: z.object({
    sessionId: Id.nullable(),
    startedBy: z.string().min(1).nullable(),
  }),
  /** A full run: nothing reused. */
  full: z.boolean(),
  previousRunId: Id.nullable(),
  state: VerificationRunState,
  startedAt: Timestamp,
  finishedAt: Timestamp.nullable(),
});
export type VerificationRun = z.infer<typeof VerificationRun>;

/** A result reused from an earlier run with the same input key. */
export const VerificationReuse = z.object({ fromRunId: Id, inputKey: z.string().min(1) });
export type VerificationReuse = z.infer<typeof VerificationReuse>;

/** One check's result on one head. */
export const VerificationCheckResult = z.object({
  id: Id,
  runId: Id,
  projectId: Id,
  prNumber: z.int().positive(),
  headSha: z.string().min(1),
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

/** One fix round: the failures it carried, who fixed them and what turned green. */
export const VerificationFixRound = z.object({
  id: Id,
  runId: Id,
  prNumber: z.int().positive(),
  /** 1-based, counted across the pull request's heads. */
  round: z.int().positive(),
  failures: z.array(
    z.object({ check: VerificationCheckName, cause: VerificationCause.nullable() }),
  ),
  fixer: VerificationFixer,
  startedAt: Timestamp,
  finishedAt: Timestamp.nullable(),
  outcome: z.enum(["pushed", "no_change", "gave_up", "stopped"]).nullable(),
  newHead: z.string().min(1).nullable(),
  turnedGreen: z.array(VerificationCheckName),
  costUsd: z.number().nonnegative().nullable(),
});
export type VerificationFixRound = z.infer<typeof VerificationFixRound>;

/** A person's accept, a Dashboard merge's acknowledgement, or a merge that wasn't verified. */
export const VerificationOverride = z.object({
  id: Id,
  projectId: Id,
  prNumber: z.int().positive(),
  headSha: z.string().min(1),
  kind: z.enum(["accept", "acknowledge", "merged_unverified"]),
  checks: z.array(VerificationCheckName),
  reason: z.string().max(VERIFICATION_TEXT_MAX),
  at: Timestamp,
});
export type VerificationOverride = z.infer<typeof VerificationOverride>;

/** A problem found after a verified pull request merged (§3.3, "Escapes"). */
export const VerificationEscape = z.object({
  id: Id,
  projectId: Id,
  prNumber: z.int().positive(),
  mergeSha: z.string().min(1),
  source: z.enum(["revert", "issue", "person"]),
  /** The reverting pull request's or the issue's number. */
  ref: z.int().positive().nullable(),
  shouldHaveCaught: z.union([VerificationCheckName, z.literal("unknown")]),
  cause: VerificationCause,
  note: z.string().max(VERIFICATION_TEXT_MAX),
  at: Timestamp,
});
export type VerificationEscape = z.infer<typeof VerificationEscape>;

/** Where a verification lesson stands (§3.4). */
export const VerificationLessonState = z.enum([
  "listed",
  "in_briefs",
  "retired",
  "restored",
  "replaced_by_check",
]);
export type VerificationLessonState = z.infer<typeof VerificationLessonState>;

/** A lesson a verification reviewer submitted, with its cause and area. */
export const VerificationLesson = z.object({
  id: Id,
  projectId: Id,
  text: z.string().min(1).max(LESSON_MAX),
  /** `lessonKey(text)`. */
  key: z.string().min(1),
  cause: VerificationCause,
  /** The longest common folder of the paths it concerns (at most three levels); null: none. */
  area: z.string().min(1).nullable(),
  runId: Id,
  prNumber: z.int().positive(),
  reviewerProvider: ProviderId.nullable(),
  times: z.int().positive(),
  state: VerificationLessonState,
  createdAt: Timestamp,
  lastSeenAt: Timestamp,
  changedAt: Timestamp.nullable(),
  replacedBy: z.object({ issue: z.int().positive(), pr: z.int().positive() }).nullable(),
});
export type VerificationLesson = z.infer<typeof VerificationLesson>;

/** `flaky.recorded`: a check that passed only on a retry, and what was flaky. */
export const VerificationFlaky = z.object({
  check: VerificationCheckName,
  items: z.array(z.string().min(1)).max(VERIFICATION_FLAKY_ITEMS_MAX),
  runId: Id,
});
export type VerificationFlaky = z.infer<typeof VerificationFlaky>;

/** `mode.changed`: a person switched verification mode for the project. */
export const VerificationModeChange = z.object({ mode: z.boolean(), by: z.literal("person") });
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
export const VerificationRunStarted = VerificationRun.extend({
  state: z.literal("running"),
  finishedAt: z.null(),
});
export type VerificationRunStarted = z.infer<typeof VerificationRunStarted>;

/** A run as it ends: any state but `running`, with its end time. */
export const VerificationRunFinished = VerificationRun.extend({
  state: VerificationRunState.exclude(["running"]),
  finishedAt: Timestamp,
});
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
    record("flaky.recorded", VerificationFlaky),
    record("lesson.recorded", VerificationLesson),
    record("lesson.changed", VerificationLesson),
    record("mode.changed", VerificationModeChange),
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
