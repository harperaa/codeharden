import { z } from "zod";
import { Id, Timestamp } from "./common";
import { LESSON_MAX } from "./factory-lessons";
import { VerificationCause } from "./harden-verification-cause";

/**
 * Lessons and code checks across projects (`docs/codeharden-verification-design.md` §3.4, steps 8
 * and 9; phase 6). A lesson that worked in one project, or a cause that keeps coming back in
 * several, may be used in all projects, but only once a person on this computer confirms its
 * text: lesson text from one repository never reaches another project's prompts by itself. A code
 * check that worked is offered to the other projects' PMs as a proposal written by code from
 * facts; no code is copied between repositories.
 *
 * A global lesson isn't a `VerificationLesson` with no project: it has its own record kinds
 * (`global_lesson.recorded`, `global_lesson.changed`), filed under its source project, and its own
 * projection table, so every per-project read of `lessons` stays as it is.
 */

/** A cause counts as recurring across projects when it recurs in this many projects or more. */
export const SHARE_REPEAT_PROJECTS = 2;

/** Shared check messages a project's PM gets per day at most (one day's proposals go together). */
export const SHARED_CHECK_MESSAGES_PER_DAY = 1;

/**
 * The line an issue carries to say it adopts a shared check: `Adopts shared check <proposal id>`.
 * The PM's message names it; code reads it from issues by the project's trusted authors.
 */
export const SHARED_CHECK_ADOPT_LINE = "Adopts shared check";

/** Why a lesson is offered for all projects: it reduced its cause, or its cause recurs widely. */
export const VerificationShareBasis = z.enum(["reduces", "recurs"]);
export type VerificationShareBasis = z.infer<typeof VerificationShareBasis>;

/**
 * A lesson a person confirmed for all projects. It reaches the briefs of every project that
 * learns from reviews (not the source lesson's own project, which carries that lesson already),
 * is measured in each project from `confirmedAt`, and is retired per project: `retiredIn` lists
 * the projects it left, `restoredIn` those where a person brought it back (code doesn't retire it
 * there again). `withdrawn`: a person took it out of every project.
 */
export const VerificationGlobalLesson = z.object({
  id: Id,
  /** The person's text, cleaned as a reviewer's lesson is (`cleanLessons`). */
  text: z.string().min(1).max(LESSON_MAX),
  /** `lessonKey(text)`. */
  key: z.string().min(1),
  cause: VerificationCause,
  /** The folder it concerns (at most three levels); null: the whole repository. */
  area: z.string().min(1).max(300).nullable(),
  basis: VerificationShareBasis,
  /** Where it came from: the project, and the lesson when there was one. */
  source: z.object({ projectId: Id, lessonId: Id.nullable() }),
  state: z.enum(["active", "withdrawn"]),
  retiredIn: z.array(Id).default([]),
  restoredIn: z.array(Id).default([]),
  confirmedAt: Timestamp,
  changedAt: Timestamp,
  /** The set-aside record file a **Start a new record** imported it from; null otherwise. */
  importedFrom: z.string().min(1).max(300).nullable().default(null),
});
export type VerificationGlobalLesson = z.infer<typeof VerificationGlobalLesson>;

/**
 * `shared_check.delivered`: the one message a project's PM got on a day, naming the shared check
 * proposals it carried. Recorded under the receiving project, so a restart doesn't send it again.
 */
export const VerificationSharedDelivery = z.object({
  projectId: Id,
  /** The day it was sent, `YYYY-MM-DD` in UTC. */
  day: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  proposalIds: z.array(Id).min(1).max(50),
});
export type VerificationSharedDelivery = z.infer<typeof VerificationSharedDelivery>;
