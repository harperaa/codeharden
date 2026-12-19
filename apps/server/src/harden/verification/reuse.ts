import { createHash } from "node:crypto";
import {
  type FactoryTuning,
  type MergeCheck,
  type ReviewVerdict,
  VERIFICATION_MAX_DELTA_CHAIN,
  type VerificationClassReviewer,
  type VerificationReview,
} from "@codeden/contracts";
import { CHECK_VERSION } from "./recorder";

/**
 * What a new head may reuse (`docs/codeharden-verification-design.md` §3.2, "Reuse: the exact
 * rule", and "Reuse can make a result red sooner; it never makes it green"). Pure: the driver
 * reads the stored reviews and asks GitHub whether one head descends from another, then asks here.
 *
 * Of the review, only our own reviewer's verdict is ever reused (a stored audit failure is the
 * other result a run may start from: `audit-reuse.ts`). Stage 0, CI, the audit and outside tools'
 * alerts are judged on every head in every run, so the final head always gets the full run of
 * everything else, and a high or critical alert still fails `security` whatever was reused.
 */

/** Raised whenever this rule or the reviewer's brief changes what a stored verdict means. */
export const REVIEW_REUSE_VERSION = 1;

const sha256 = (parts: unknown[]) =>
  createHash("sha256").update(JSON.stringify(parts)).digest("hex");

/**
 * What a review judged besides the diff, and the settings it ran under: a change to any of them
 * means a new review. An outside pull request's read-only review is never taken for an ordinary
 * one, or the other way round; the branch it targets is what the diff was read against; the
 * title and description carry the acceptance criteria the verdict was given for (unknown, null,
 * never matches a known one). A person's reviewer for the run's change class (phase 4b) is part
 * of it when set, so a verdict given under another model or effort is never reused; without one
 * the key is what it was before that setting existed.
 */
export function reviewSettingsKey(i: {
  outside: boolean;
  tuning: Pick<FactoryTuning, "reviewerProvider" | "reviewerModel" | "reviewerFallback">;
  baseBranch: string;
  title: string | null;
  body: string | null;
  classReviewer?: VerificationClassReviewer | null;
}): string {
  return sha256([
    "review-settings",
    i.outside,
    i.tuning.reviewerProvider,
    i.tuning.reviewerModel,
    i.tuning.reviewerFallback,
    i.baseBranch,
    i.title,
    i.body,
    ...(i.classReviewer
      ? [{ classModel: i.classReviewer.model, classEffort: i.classReviewer.effort }]
      : []),
  ]);
}

/**
 * `inputKey = sha256(check, checkVersion, settingsKey, inputs)` for the review: its input is the
 * pull request's `diffKey`, or, when that is unknown, the head itself (so only the same head with
 * a known diff can ever match: see `planReview`).
 */
export function reviewInputKey(i: {
  diffKey: string | null;
  headSha: string;
  settingsKey: string;
}): string {
  return sha256([
    "review",
    CHECK_VERSION,
    REVIEW_REUSE_VERSION,
    i.settingsKey,
    i.diffKey ?? `head:${i.headSha}`,
  ]);
}

/**
 * A verdict every part of which passed: approved, every criterion met, aligned with the vision,
 * tests adequate, no security concern. Only such a result is reused; a failed one never is.
 */
export function cleanVerdict(v: ReviewVerdict): boolean {
  return (
    v.verdict === "approve" &&
    v.criteria.every((c) => c.met) &&
    v.vision.aligned &&
    v.tests.adequate &&
    v.security.concerns.length === 0
  );
}

export type ReviewPlan =
  /** The stored verdict stands for this head: nothing it judged changed. */
  | { kind: "reuse"; from: VerificationReview; why: string }
  /** Only the commits since `from` are reviewed, with its verdict and findings in the brief. */
  | { kind: "delta"; from: VerificationReview; chain: number }
  /** A whole review, and why nothing could be reused. */
  | { kind: "whole"; why: string };

/**
 * How the review of a new run is done, in this order:
 *
 * 1. An outside pull request is always reviewed whole (its reviewer reads only, in a sandbox).
 * 2. No stored review on the pull request, or one under other settings, another base branch or
 *    another title or description: whole.
 * 3. The stored verdict passed and its `diffKey` is known and equal to this head's (the same head,
 *    or a push that only brought the default branch in): reused, the factory's own approval rule.
 * 4. Both diff keys are known, this head descends from the stored review's head (GitHub says so;
 *    unknown counts as no), and fewer than two delta reviews came in a row: a delta review of the
 *    commits between them.
 * 5. Otherwise: whole.
 */
export function planReview(i: {
  outside: boolean;
  headSha: string;
  diffKey: string | null;
  settingsKey: string;
  /** The newest stored review on this pull request; null when none. */
  previous: VerificationReview | null;
  /** Whether `headSha` descends from `previous.headSha`; null when GitHub couldn't say. */
  descends: boolean | null;
}): ReviewPlan {
  const p = i.previous;
  if (i.outside) return { kind: "whole", why: "an outside pull request is always reviewed whole" };
  if (!p) return { kind: "whole", why: "no earlier review of this pull request" };
  if (p.settingsKey !== i.settingsKey) {
    return {
      kind: "whole",
      why: "the review settings, the base branch, the title or the description changed since the earlier review",
    };
  }
  if (p.diffKey !== null && p.diffKey === i.diffKey && cleanVerdict(p.verdict)) {
    return {
      kind: "reuse",
      from: p,
      why:
        p.headSha === i.headSha
          ? "the same head was reviewed already"
          : "the change's own lines are unchanged since the review",
    };
  }
  const keysKnown = p.diffKey !== null && i.diffKey !== null;
  if (
    p.headSha !== i.headSha &&
    keysKnown &&
    i.descends === true &&
    p.chain < VERIFICATION_MAX_DELTA_CHAIN
  ) {
    return { kind: "delta", from: p, chain: p.chain + 1 };
  }
  return {
    kind: "whole",
    why:
      p.headSha === i.headSha
        ? "the earlier review of this head didn't pass, or its diff is unknown"
        : !keysKnown
          ? "the diff of this head or of the reviewed one is unknown"
          : i.descends !== true
            ? "this head doesn't descend from the reviewed one (or GitHub couldn't say)"
            : `${VERIFICATION_MAX_DELTA_CHAIN} delta reviews came in a row`,
  };
}

/** The checks a reused verdict decides: the review itself and the reviewer's view of the tests. */
export const DECIDED_BY_VERDICT: ReadonlySet<MergeCheck["name"]> = new Set(["review", "tests"]);
