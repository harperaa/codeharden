import { z } from "zod";
import { Id, Timestamp } from "./common";
import { LESSON_MAX } from "./factory-lessons";
import {
  VerificationCause,
  VerificationLesson,
  VerificationOrigin,
  VerificationProposal,
  VerificationProposalDecision,
} from "./harden-verification";

/**
 * The learning loop (`docs/codeharden-verification-design.md` §3.4, phase 5): verification
 * lessons in briefs and system prompts, each measured against the failure it came from, retired
 * when it has no effect, and proposals for code checks, process fixes and `AGENTS.md` lines.
 */

/** Most verification lessons a brief or system prompt carries (of the factory's 20 places). */
export const VERIFICATION_LESSONS_IN_BRIEF = 5;

/** Days before a lesson entered briefs that its "before" figure covers. */
export const LESSON_EFFECT_BEFORE_DAYS = 30;

/** Fewer failures of its cause than this before: the lesson is not measurable. */
export const LESSON_MIN_BEFORE_FAILURES = 3;

/** Fewer runs than this since it entered briefs: too early to tell. */
export const LESSON_MIN_AFTER_RUNS = 10;

/** "After" at or above this share of "before": no effect. */
export const LESSON_NO_EFFECT_RATIO = 0.8;

/** A cause (or process cause) this many times in `PROPOSAL_WINDOW_DAYS` is proposed. */
export const PROPOSAL_REPEAT_COUNT = 3;

/** The window a repeated cause is counted in. */
export const PROPOSAL_WINDOW_DAYS = 30;

/** Days in a row a lesson must reduce its cause before it is proposed for `AGENTS.md`. */
export const AGENTS_MD_REDUCES_DAYS = 60;

/**
 * A lesson's effect (§3.4, step 4), decided in this order: fewer than 3 failures before → not
 * measurable; fewer than 10 runs after → too early; after ≥ 0.8 × before → no effect; else
 * reduces.
 */
export const VerificationLessonVerdict = z.enum([
  "reduces",
  "no_effect",
  "too_early",
  "not_measurable",
]);
export type VerificationLessonVerdict = z.infer<typeof VerificationLessonVerdict>;

/** Runs touching a lesson's area, how many of them failed with its cause, per 10 runs. */
export const VerificationLessonFigures = z.object({
  runs: z.int().nonnegative(),
  failures: z.int().nonnegative(),
  /** Null when there were no runs. */
  per10: z.number().nonnegative().nullable(),
});
export type VerificationLessonFigures = z.infer<typeof VerificationLessonFigures>;

export const VerificationLessonEffect = z.object({
  origin: VerificationOrigin,
  /** When it entered briefs; the two windows meet there. */
  enteredBriefsAt: Timestamp,
  before: VerificationLessonFigures,
  after: VerificationLessonFigures,
  verdict: VerificationLessonVerdict,
});
export type VerificationLessonEffect = z.infer<typeof VerificationLessonEffect>;

/** A verification lesson as the page shows it. */
export const VerificationLessonView = z.object({
  lesson: VerificationLesson,
  /** Whether briefs and system prompts carry it now. */
  inBriefs: z.boolean(),
  /** When a listed lesson may enter briefs (its delay); null once it isn't listed. */
  briefsFrom: Timestamp.nullable(),
  /** Its effect once it has entered briefs; null before. */
  effect: VerificationLessonEffect.nullable(),
});
export type VerificationLessonView = z.infer<typeof VerificationLessonView>;

/**
 * A factory lesson as the page shows it. The factory stores no cause, so its effect is read from
 * what it keeps: a reviewer recording the same lesson again after it entered briefs means it
 * didn't prevent the finding, so it is flagged "no effect", with Forget beside it. It is never
 * forgotten automatically: Forget is final.
 */
export const VerificationFactoryLessonView = z.object({
  id: Id,
  text: z.string().min(1).max(LESSON_MAX),
  times: z.int().positive(),
  createdAt: Timestamp,
  lastSeenAt: Timestamp,
  /** When it entered (or enters) the factory's briefs. */
  inBriefsAt: Timestamp,
  noEffect: z.boolean(),
});
export type VerificationFactoryLessonView = z.infer<typeof VerificationFactoryLessonView>;

/**
 * Corrections of one cause in the last `PROPOSAL_WINDOW_DAYS`: failures a fix round turned green,
 * and outside review tools' findings confirmed addressed, by who fixed them.
 */
export const VerificationCorrectionCount = z.object({
  cause: VerificationCause,
  count: z.int().nonnegative(),
  by: z.partialRecord(
    z.enum(["owning_session", "fixer_session", "person", "none", "outside_addressed"]),
    z.int().nonnegative(),
  ),
});
export type VerificationCorrectionCount = z.infer<typeof VerificationCorrectionCount>;

/**
 * A shared check proposal from another project, as this project's block shows it under "Proposed
 * checks" (phase 6): the source's proposal, this project's decision if one was recorded, and, once
 * the adopting issue's pull request merged here, the check's effect in this project.
 */
export const VerificationIncomingSharedCheck = z.object({
  proposal: VerificationProposal,
  sourceName: z.string().min(1).max(200),
  /** The source project is archived or gone; the proposal stays. */
  sourceArchived: z.boolean(),
  decision: VerificationProposalDecision.nullable(),
  effect: VerificationLessonEffect.nullable(),
});
export type VerificationIncomingSharedCheck = z.infer<typeof VerificationIncomingSharedCheck>;

/** `GET …/verification/projects/:id/learning`: one project's lessons and proposals. */
export const VerificationLearningView = z.object({
  projectId: Id,
  /** The factory's "Learn from reviews" for the project: off, no lesson reaches any brief. */
  learnFromReviews: z.boolean(),
  /** Verification mode: on, agent sessions get the lessons in their system prompt too. */
  mode: z.boolean(),
  lessons: z.array(VerificationLessonView),
  factoryLessons: z.array(VerificationFactoryLessonView),
  /** Open and filed proposals first, then the rest, newest first. */
  proposals: z.array(VerificationProposal),
  /** Corrections by cause over the last 30 days, most first. */
  corrections: z.array(VerificationCorrectionCount),
  /** Shared check proposals from other projects (phase 6), newest first. */
  sharedChecks: z.array(VerificationIncomingSharedCheck).default([]),
});
export type VerificationLearningView = z.infer<typeof VerificationLearningView>;

/** A person's action on a lesson: retire or restore a verification lesson, forget a factory one. */
export const VerificationLessonAction = z.enum(["retire", "restore", "forget"]);
export type VerificationLessonAction = z.infer<typeof VerificationLessonAction>;

/** A person's action on a proposal: file it as an issue, or dismiss it with a reason. */
export const VerificationProposalAction = z.enum(["file", "dismiss"]);
export type VerificationProposalAction = z.infer<typeof VerificationProposalAction>;

/** The body of `POST …/proposals/:id/:action`: a dismissal's reason. */
export const VerificationProposalActionBody = z.strictObject({
  reason: z.string().trim().min(1).max(500).optional(),
});
export type VerificationProposalActionBody = z.infer<typeof VerificationProposalActionBody>;
