import { LESSONS_IN_BRIEF, type Session } from "@codeden/contracts";
import { lessonsBlock } from "../../services/factory/prompts";
import { REVIEW_WORK_KEY_PREFIX } from "./active-run";
import { mergeBriefLessons } from "./learning-rules";

/**
 * Where verification's lessons reach agents (`docs/codeharden-verification-design.md` §3.4, step
 * 3; §5, call sites 4 and 5): after the factory's own lessons in its builders' and reviewers'
 * briefs, in the system prompt of agent sessions of a project in verification mode, and in
 * verification's own reviewer's brief. The learning service registers what to give when it
 * starts; until then, and whenever it can't answer, nothing is added. Only lessons the promotion
 * rule put in briefs are ever given (`learning-rules.ts`, `briefLessons`).
 */

/** What the learning service answers. */
export interface LessonSource {
  /** The project's verification lessons in briefs now, newest first; empty while it doesn't learn. */
  lessons(projectId: string): string[];
  /** Whether the project is in verification mode (its agent sessions get the lessons too). */
  modeActive(projectId: string): boolean;
}

let source: LessonSource | null = null;

/** Set (or clear, with null) where lessons come from. */
export function setVerificationLessonSource(next: LessonSource | null): void {
  source = next;
}

/** The lessons, or none when there is no source or it fails: a brief never fails over them. */
function lessonsOf(projectId: string): string[] {
  try {
    return source?.lessons(projectId) ?? [];
  } catch {
    return [];
  }
}

/**
 * Call site 4 (`services/factory/lessons.ts`): the factory's brief lessons with the project's
 * verification lessons after them, within the factory's 20 places (at most 5 of them).
 */
export function withVerificationBriefLessons(projectId: string, factory: string[]): string[] {
  const extra = lessonsOf(projectId);
  return extra.length === 0 ? factory : mergeBriefLessons(factory, extra, LESSONS_IN_BRIEF);
}

/**
 * Call site 5 (`withDecisionGuidance` in the session launcher): an agent session of a project in
 * verification mode gets the project's lessons as notes after the system prompt. Other roles,
 * sessions without a project and projects not in the mode get nothing.
 */
export function sessionLessonsBlock(
  session: Pick<Session, "role" | "projectId" | "workKey"> | undefined,
): string | null {
  if (session?.role !== "agent" || !session.projectId) return null;
  // A verification reviewer gets lessons only in its brief, and an outside pull request's none.
  if (session.workKey.startsWith(REVIEW_WORK_KEY_PREFIX)) return null;
  try {
    if (!source?.modeActive(session.projectId)) return null;
  } catch {
    return null;
  }
  const block = lessonsBlock(lessonsOf(session.projectId));
  return block || null;
}

/** Verification's own reviewer's brief, with the project's lessons after it. */
export function withReviewerLessons(brief: string, projectId: string): string {
  const block = lessonsBlock(lessonsOf(projectId));
  return block ? `${brief}\n\n${block}` : brief;
}
