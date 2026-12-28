import {
  ReasoningEffort,
  type VerificationChangeClass,
  type VerificationClassReviewer,
  type VerificationReviewByClass,
  VerificationReviewClass,
  type VerificationReviewerUsed,
} from "@codeden/contracts";

/**
 * The reviewer per change class (`docs/codeharden-verification-design.md` §3.1, "Review effort by
 * change class"; phase 4b). Code picks the reviewer as before (`pickReviewer`: the factory
 * tuning's provider and model, another provider than the author's when it can); a person's
 * setting for the run's class then sets its model and reasoning effort. A `sensitive` change, a
 * class without a setting and a run whose class isn't known keep the picked reviewer as it is, at
 * the provider's default effort. Only the reviewer changes: every class is judged by the same
 * checks.
 */

/** The person's setting for this class; null for `sensitive`, an unset class or no class. */
export function classReviewer(
  byClass: VerificationReviewByClass,
  cls: VerificationChangeClass | null,
): VerificationClassReviewer | null {
  const settable = VerificationReviewClass.safeParse(cls);
  if (!settable.success) return null;
  const entry = byClass[settable.data];
  return entry && (entry.model !== null || entry.effort !== null) ? entry : null;
}

/** The reviewer a run uses: the picked one, with the class's model and effort when set. */
export function reviewerForClass(
  picked: { provider: string; model: string | null },
  byClass: VerificationReviewByClass,
  cls: VerificationChangeClass | null,
): VerificationReviewerUsed {
  const set = classReviewer(byClass, cls);
  return {
    provider: picked.provider,
    model: set?.model ?? picked.model,
    effort: set?.effort ?? null,
  };
}

/** A recorded effort as a session's start takes it; null (the provider's default) otherwise. */
export function startEffort(used: VerificationReviewerUsed): ReasoningEffort | null {
  const effort = ReasoningEffort.safeParse(used.effort);
  return effort.success ? effort.data : null;
}
