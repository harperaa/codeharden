import { randomUUID } from "node:crypto";
import type { ReviewVerdict, VerificationFinding, VerificationReview } from "@codeden/contracts";
import { errorMessage } from "../../services/errors";
import type { ActiveRun } from "./active-run";
import type { VerificationPorts } from "./ports";
import type { PrRun, VerificationRecordDb } from "./record-db";
import { planReview, type ReviewPlan, reviewInputKey, reviewSettingsKey } from "./reuse";
import { classReviewer } from "./review-class";

/**
 * How a run gets its review (`docs/codeharden-verification-design.md` §3.2, phase 4): a stored
 * verdict reused, a delta review of the commits since the last reviewed head, or a whole review.
 * Decided once per run, before any reviewer starts; a retarget decides again.
 */
export interface RunReview {
  plan: ReviewPlan;
  settingsKey: string;
  /** This head's review input key, recorded with the review check either way. */
  inputKey: string;
  /** A delta review's brief: the earlier review's own findings (our reviewer's, text included). */
  earlier: VerificationFinding[];
}

/** The pull request's stored reviews, oldest first. */
export function storedReviews(
  db: VerificationRecordDb,
  projectId: string,
  prNumber: number,
): VerificationReview[] {
  return db
    .records({ projectId, kinds: ["review.recorded"] })
    .flatMap((r) =>
      r.kind === "review.recorded" && r.payload.prNumber === prNumber ? [r.payload] : [],
    );
}

/** Decide the run's review from the record and, for a delta, GitHub's compare. */
export async function decideReview(
  ports: VerificationPorts,
  db: VerificationRecordDb,
  a: ActiveRun,
): Promise<RunReview> {
  const { run } = a;
  const diffKey = a.pr?.diffKey ?? null;
  const settingsKey = reviewSettingsKey({
    outside: a.outside,
    tuning: ports.tuning(run.projectId),
    baseBranch: a.baseBranch,
    title: a.pr?.title ?? null,
    body: a.pr?.body ?? null,
    classReviewer: classReviewer(a.settings.reviewByClass, run.changeClass),
  });
  const inputKey = reviewInputKey({ diffKey, headSha: run.headSha, settingsKey });
  const previous = storedReviews(db, run.projectId, run.prNumber).at(-1) ?? null;
  let descends: boolean | null = null;
  // Asked only when a delta could follow: GitHub's answer, never a guess from the branch.
  if (previous && !a.outside && previous.headSha !== run.headSha) {
    descends = await ports.github
      .descends(run.projectId, previous.headSha, run.headSha)
      .catch((error: unknown) => {
        ports.log(`verification: #${run.prNumber}: compare heads: ${errorMessage(error)}`);
        return null;
      });
  }
  const plan = planReview({
    outside: a.outside,
    headSha: run.headSha,
    diffKey,
    settingsKey,
    previous,
    descends,
  });
  const earlier =
    plan.kind === "delta"
      ? db
          .findings({ projectId: run.projectId, prNumber: run.prNumber })
          .filter((f) => f.runId === plan.from.runId && f.source === "reviewer")
      : [];
  return { plan, settingsKey, inputKey, earlier };
}

/** The verdict as stored for the head it was asked about (`review.recorded`). */
export function recordReview(
  db: VerificationRecordDb,
  now: () => Date,
  run: PrRun,
  review: RunReview,
  verdict: ReviewVerdict,
  diffKey: string | null,
): VerificationReview {
  const delta = review.plan.kind === "delta" ? review.plan : null;
  const payload: VerificationReview = {
    id: randomUUID(),
    projectId: run.projectId,
    runId: run.id,
    prNumber: run.prNumber,
    headSha: run.headSha,
    diffKey,
    inputKey: review.inputKey,
    settingsKey: review.settingsKey,
    scope: delta ? "delta" : "whole",
    deltaFrom: delta ? delta.from.headSha : null,
    chain: delta ? delta.chain : 0,
    verdict,
    reviewer: run.reviewerUsed,
    at: now().toISOString(),
  };
  db.append({ projectId: run.projectId, at: payload.at, kind: "review.recorded", payload });
  return payload;
}
