import { z } from "zod";
import { Id } from "./common";
import { LESSON_MAX } from "./factory-lessons";
import {
  VerificationCause,
  VerificationGlobalLesson,
  VerificationProposal,
  VerificationShareBasis,
} from "./harden-verification";
import { VerificationLessonEffect } from "./harden-verification-learning";

/**
 * The "All projects" block's Shared lines on the Verification page (phase 6,
 * `docs/codeharden-verification-page.md`): lessons offered for all projects, the global lessons a
 * person confirmed with where each is in force and what it did there, and each shared check with
 * its adoption. Every action is a person's, on this computer.
 */

/**
 * A lesson offered for all projects: one that reduced its cause in its project, or a cause seen on
 * 3 runs in 30 days in each of 2 or more projects. `text` is the source lesson's, as a starting
 * point the person reads and may edit; a recurring cause without a lesson has none, and the
 * person writes it.
 */
export const VerificationShareCandidate = z.object({
  /** What makes it this candidate; the confirmation names it. */
  key: z.string().min(1).max(500),
  basis: VerificationShareBasis,
  cause: VerificationCause,
  area: z.string().min(1).max(300).nullable(),
  sourceProjectId: Id,
  lessonId: Id.nullable(),
  text: z.string().min(1).max(LESSON_MAX).nullable(),
  /** The projects the cause recurred in, with its runs there in the last 30 days. */
  projects: z.array(z.object({ projectId: Id, runs: z.int().nonnegative() })),
  /** The source lesson's effect, for `reduces`. */
  effect: VerificationLessonEffect.nullable(),
});
export type VerificationShareCandidate = z.infer<typeof VerificationShareCandidate>;

/** A global lesson in one project: carried now, retired there, and its effect there. */
export const VerificationGlobalLessonProject = z.object({
  projectId: Id,
  /** The source lesson's own project: it carries that lesson, not this copy. */
  source: z.boolean(),
  inBriefs: z.boolean(),
  retired: z.boolean(),
  effect: VerificationLessonEffect.nullable(),
});
export type VerificationGlobalLessonProject = z.infer<typeof VerificationGlobalLessonProject>;

export const VerificationGlobalLessonView = z.object({
  lesson: VerificationGlobalLesson,
  projects: z.array(VerificationGlobalLessonProject),
});
export type VerificationGlobalLessonView = z.infer<typeof VerificationGlobalLessonView>;

/** A shared check as its source shows it: "adopted by N projects, improved in M". */
export const VerificationSharedCheckSummary = z.object({
  proposal: VerificationProposal,
  sourceName: z.string().min(1).max(200),
  adopted: z.int().nonnegative(),
  improved: z.int().nonnegative(),
  declined: z.int().nonnegative(),
});
export type VerificationSharedCheckSummary = z.infer<typeof VerificationSharedCheckSummary>;

/** `GET …/verification/shared`. */
export const VerificationSharedView = z.object({
  candidates: z.array(VerificationShareCandidate),
  lessons: z.array(VerificationGlobalLessonView),
  checks: z.array(VerificationSharedCheckSummary),
});
export type VerificationSharedView = z.infer<typeof VerificationSharedView>;

/** `POST …/verification/shared/lessons`: a person confirms a candidate with its (edited) text. */
export const VerificationGlobalLessonConfirm = z.strictObject({
  candidate: z.string().min(1).max(500),
  text: z.string().trim().min(1).max(LESSON_MAX),
});
export type VerificationGlobalLessonConfirm = z.infer<typeof VerificationGlobalLessonConfirm>;

/** A person's action on a global lesson: retire or restore it in one project, or withdraw it. */
export const VerificationGlobalLessonAction = z.enum(["retire", "restore", "withdraw"]);
export type VerificationGlobalLessonAction = z.infer<typeof VerificationGlobalLessonAction>;

/** The body of `POST …/shared/lessons/:id/:action`: the project, for retire and restore. */
export const VerificationGlobalLessonActionBody = z.strictObject({ projectId: Id.optional() });
export type VerificationGlobalLessonActionBody = z.infer<typeof VerificationGlobalLessonActionBody>;

/**
 * `POST …/projects/:id/shared-checks/:proposalId/decision`: a person records the project's
 * decision. A decline needs its reason, an adoption the project's own issue.
 */
export const VerificationSharedCheckDecisionBody = z
  .strictObject({
    decision: z.enum(["adopt", "decline"]),
    reason: z.string().trim().max(500).default(""),
    issue: z.int().positive().optional(),
    changes: z.string().trim().min(1).max(500).optional(),
  })
  .superRefine((b, ctx) => {
    if (b.decision === "decline" && b.reason === "") {
      ctx.addIssue({ code: "custom", path: ["reason"], message: "A decline needs a reason" });
    }
    if (b.decision === "adopt" && b.issue === undefined) {
      ctx.addIssue({
        code: "custom",
        path: ["issue"],
        message: "An adoption names the project's own issue",
      });
    }
  });
export type VerificationSharedCheckDecisionBody = z.infer<
  typeof VerificationSharedCheckDecisionBody
>;
