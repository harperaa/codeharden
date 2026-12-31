import type {
  ActedForOwner,
  FactoryItem,
  OwnerGrantCover,
  VerificationCause,
  VerificationCheckResult,
} from "@codeden/contracts";
import { ERROR_RETRIES } from "./admission";
import { latestPerCheck } from "./record-db";
import { storedReviews } from "./review-plan";
import { notPassedOn } from "./run-end";
import type { VerificationService } from "./service";

/**
 * What verification says about a manager's merge (`merge_pull_request`,
 * `docs/codeharden-owner-grants.md`). While the mode applies, a merge waits for a passed
 * verification of that exact head. Only when verification itself couldn't finish, or stopped for
 * protected areas (`broken`), may a manager go on, on CI and an independent review, and that is
 * recorded as an override. Which it is comes from the record, never from what the manager says.
 */
export type MergeGate =
  /** Nothing is waited for; `note` says what stood in for it, or null when it passed. */
  | { state: "open"; note: string | null }
  | { state: "wait"; why: string }
  | {
      state: "broken";
      why: string;
      /** Verification's own reviewer approved exactly this head before it broke. */
      reviewed: boolean;
      /** What the owner's words have to cover besides merging. */
      needs: readonly OwnerGrantCover[];
      /** An outside pull request: only a review done in a sandbox counts. */
      sandboxed: boolean;
    };

/**
 * What a failed check's cause means for a manager's merge:
 * - `found`: something is wrong with the change, or a review, a test or CI says so. Never cleared.
 * - `unjudged`: verification or CI couldn't judge. CI and an independent review stand in.
 * - `protected`: the owner's to allow. Their words for protected areas do, with the same review.
 * - `size`: the manager's to settle; verification then runs again and judges the rest.
 */
const MEANS: Readonly<Record<VerificationCause, "found" | "unjudged" | "protected" | "size">> = {
  protected_path: "protected",
  oversize: "size",
  reviewer_stalled: "unjudged",
  provider_unavailable: "unjudged",
  github_error: "unjudged",
  ci_not_started: "unjudged",
  ci_stuck: "unjudged",
  ci_unconfirmed: "unjudged",
  no_safe_place: "unjudged",
  missing_test_results: "found",
  missing_ui_evidence: "found",
  type_error: "found",
  lint: "found",
  test_failure: "found",
  build: "found",
  ci_other: "found",
  criterion_unmet: "found",
  vision: "found",
  missing_tests: "found",
  security_concern: "found",
  vulnerable_dependency: "found",
  defect: "found",
  docs_mismatch: "found",
  conflict: "found",
  other: "found",
};
const means = (c: Pick<VerificationCheckResult, "cause">) => (c.cause ? MEANS[c.cause] : "found");

const said = (c: { check: string; detail: string | null }) =>
  `${c.check}${c.detail ? ` (${c.detail.slice(0, 150)})` : ""}`;

const PROTECTED: readonly OwnerGrantCover[] = ["protected_areas"];

type Service = Pick<VerificationService, "db" | "settings" | "modeActive" | "modeUnknown">;

/** A factory item goes by the factory's own checks and its reviewer's verdict on this head. */
function factoryGate(
  service: Service,
  { item, verdictHead }: { item: Pick<FactoryItem, "checks">; verdictHead: string | null },
  head: string,
): MergeGate {
  const open = item.checks.filter((c) => c.state !== "pass" && c.state !== "skipped");
  const reviewed = verdictHead === head;
  if (item.checks.length > 0 && open.length === 0 && reviewed) {
    return { state: "open", note: "The factory's own checks passed." };
  }
  const areas = open.find((c) => c.name === "protected_paths" && c.state === "fail");
  // The factory stops there too: what it hadn't judged yet is still pending.
  if (areas && open.every((c) => c === areas || c.state === "pending")) {
    const record = service.db.status();
    if (record.state !== "ok") return unrecorded(record.reason);
    return {
      state: "broken",
      why: `the factory stopped because it changes protected areas: ${said({ check: areas.name, detail: areas.detail })}`,
      reviewed: reviewed && item.checks.some((c) => c.name === "review" && c.state === "pass"),
      needs: PROTECTED,
      sandboxed: false,
    };
  }
  const left = open.map((c) => said({ check: c.name, detail: c.detail })).join("; ");
  return {
    state: "wait",
    why: `it is a factory item, and the factory's own checks and review haven't all passed on this head${left ? `: ${left}` : ""}`,
  };
}

/** An override couldn't be recorded, so nothing is merged past verification. */
const unrecorded = (reason: string | null): MergeGate => ({
  state: "wait",
  why: `the verification record can't be used (${reason}), so nothing about this merge could be kept. The owner starts a new one on the Verification page`,
});

export function mergeGate(
  service: Service,
  at: { projectId: string; number: number; head: string; now: Date },
  /** The factory's item for this pull request, and the head its reviewer's verdict is on. */
  factory: { item: Pick<FactoryItem, "checks">; verdictHead: string | null } | null,
): MergeGate {
  const { projectId, number, head } = at;
  const wait = (why: string): MergeGate => ({ state: "wait", why });
  const unknown = service.modeUnknown(projectId);
  if (!unknown && !service.modeActive(projectId)) {
    return { state: "open", note: "Verification is off." };
  }
  if (factory) return factoryGate(service, factory, head);
  const record = service.db.status();
  if (record.state !== "ok") return unrecorded(record.reason);
  if (unknown) {
    return wait(
      "whether verification is on for this project can't be read. Switch it on (owner_change, verification.settings), or the owner chooses with the switch above the PM thread",
    );
  }
  const onHead = service.db
    .runs({ projectId, prNumber: number })
    .filter((r) => r.origin === "verification" && r.headSha === head);
  const last = onHead.at(-1);
  if (last?.state === "passed") return { state: "open", note: null };
  if (!last) {
    return wait(
      "this head hasn't been verified yet. verification.run (owner_change) or verify_pull_request starts it",
    );
  }
  const accepted = service.db
    .records({ projectId, kinds: ["override.recorded"] })
    .some(
      (r) =>
        r.kind === "override.recorded" &&
        r.payload.kind === "accept" &&
        r.payload.prNumber === number &&
        r.payload.headSha === head,
    );
  if (accepted && last.state !== "running") {
    return { state: "open", note: "The owner accepted this head on the Verification page." };
  }
  // From its own start: an older run on this head says nothing about how long this one takes.
  const minutes = Math.floor((at.now.getTime() - Date.parse(last.startedAt)) / 60_000);
  const limit = service.settings.project(projectId).ciPendingMinutes;
  if (last.state === "running" && minutes < limit) {
    return wait(`verification of this head is still running (${minutes} of ${limit} minutes)`);
  }
  // Each check's latest completed result over every run on this head: a failure stands until a
  // later run completes that same check. One that stopped early, still runs or couldn't judge
  // says nothing about it.
  const stands = latestPerCheck(
    onHead
      .flatMap((r) => service.db.checks({ runId: r.id }))
      .filter((c) => c.state === "pass" || (c.state === "fail" && means(c) !== "unjudged")),
  ).filter((c) => c.state === "fail");
  // What a check or a reviewer found is fixed, never merged past.
  const found = stands.filter((c) => means(c) === "found");
  if (found.length > 0) {
    return wait(
      `verification found something on this head: ${found.map(said).join("; ")}. Have it fixed; only the owner can accept the head as it is, on the Verification page`,
    );
  }
  const size = stands.find((c) => means(c) === "size");
  if (size) {
    return wait(
      `verification stopped at its size: ${said(size)}. Have it split. When it can't be, allow it with allow_large_pull_request and your reason: verification then judges the rest (start it with verification.run when it doesn't by itself)`,
    );
  }
  const review = storedReviews(service.db, projectId, number)
    .filter((r) => r.headSha === head)
    .at(-1);
  if (review && review.verdict.verdict !== "approve") {
    return wait("verification's reviewer didn't approve this head");
  }
  const areas = stands.find((c) => means(c) === "protected");
  const broken = (why: string): MergeGate => ({
    state: "broken",
    why: areas ? `${why}. It changes protected areas: ${said(areas)}` : why,
    reviewed: !!review,
    needs: areas ? PROTECTED : [],
    sandboxed: onHead.some((r) => r.origin === "verification" && r.outside),
  });
  switch (last.state) {
    case "running":
      return broken(`verification has run for ${minutes} minutes, past its limit of ${limit}`);
    case "error":
      return onHead.every((r) => r.state === "error") && onHead.length <= ERROR_RETRIES
        ? wait("verification ended in an error and is tried again by itself")
        : broken("verification ended in an error, also when it was tried again");
    case "needs_person":
    // No CI reported or nobody could review: nothing judged it, so CI and a review stand in.
    case "not_verified":
    case "failed": {
      const failed = latestPerCheck(service.db.checks({ runId: last.id })).filter(
        (c) => c.state === "fail",
      );
      if (failed.some((c) => means(c) === "protected")) {
        return broken("verification stopped before its review");
      }
      if (failed.length > 0) {
        return broken(`verification couldn't finish: ${failed.map((c) => c.cause).join(", ")}`);
      }
    }
  }
  return wait(
    `verification of this head ended ${last.state} and doesn't say why. Start it again (owner_change, verification.run)`,
  );
}

/** A manager's merge past a broken verification: why, and on whose words. */
export interface ManagerMerge {
  reason: string;
  through: ActedForOwner;
}

const keyOf = (projectId: string, number: number, head: string) => `${projectId}:${number}:${head}`;

/**
 * Runs a manager's merge and records it as the head's one `merged_unverified` override. The
 * app's own look at a merge (`mergedAfterEnd`) may come first, while the merge call still waits
 * on GitHub: it then finds the manager's reason here.
 */
export class ManagerMerges {
  private readonly under = new Map<string, ManagerMerge>();

  constructor(private readonly service: Pick<VerificationService, "db" | "recordOverride">) {}

  of(projectId: string, number: number, head: string): ManagerMerge | undefined {
    return this.under.get(keyOf(projectId, number, head));
  }

  async run<T extends { merged: boolean }>(
    pr: { projectId: string; number: number; head: string },
    by: ManagerMerge,
    merge: () => Promise<T>,
  ): Promise<T & { recorded: boolean }> {
    const { db } = this.service;
    const { projectId, number, head } = pr;
    const key = keyOf(projectId, number, head);
    this.under.set(key, by);
    try {
      const done = await merge();
      try {
        if (done.merged && !mergeRecorded(db, projectId, number, head)) {
          const run = db
            .runs({ projectId, prNumber: number })
            .filter((r) => r.headSha === head)
            .at(-1);
          this.service.recordOverride(pr, run ? notPassedOn(db, run.id) : [], by);
        }
        return { ...done, recorded: done.merged };
      } catch {
        // It is merged all the same: the caller tells the owner that the record misses it.
        return { ...done, recorded: false };
      }
    } finally {
      this.under.delete(key);
    }
  }
}

/** Whether the merge of this head is in the record as `merged_unverified` already. */
export function mergeRecorded(
  db: VerificationService["db"],
  projectId: string,
  number: number,
  head: string,
): boolean {
  return db
    .records({ projectId, kinds: ["override.recorded"] })
    .some(
      (r) =>
        r.kind === "override.recorded" &&
        r.payload.prNumber === number &&
        r.payload.kind === "merged_unverified" &&
        r.payload.headSha === head,
    );
}
