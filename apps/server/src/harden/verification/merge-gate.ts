import type { ActedForOwner, FactoryItem, VerificationCause } from "@codeden/contracts";
import { ERROR_RETRIES } from "./admission";
import { latestPerCheck } from "./record-db";
import { storedReviews } from "./review-plan";
import { notPassedOn } from "./run-end";
import type { VerificationService } from "./service";

/**
 * What verification says about a manager's merge (`merge_pull_request`,
 * `docs/codeharden-owner-grants.md`). While the mode applies, a merge waits for a passed
 * verification of that exact head. Only when verification itself couldn't finish (`broken`) may
 * a manager go on, on CI and an independent review, and that is recorded as an override. Whether
 * it is broken is read from the record, never from what the manager says.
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
    };

/** A check that failed for one of these says verification or CI couldn't judge, not what is wrong. */
const COULD_NOT_JUDGE = new Set<VerificationCause | null>([
  "reviewer_stalled",
  "provider_unavailable",
  "github_error",
  "ci_not_started",
  "ci_stuck",
  "ci_unconfirmed",
]);

type Service = Pick<VerificationService, "db" | "settings" | "modeActive">;

export function mergeGate(
  service: Service,
  at: { projectId: string; number: number; head: string; now: Date },
  /** The factory's item for this pull request, and the head its reviewer's verdict is on. */
  factory: { item: Pick<FactoryItem, "checks">; verdictHead: string | null } | null,
): MergeGate {
  const { projectId, number, head } = at;
  const wait = (why: string): MergeGate => ({ state: "wait", why });
  if (!service.modeActive(projectId)) return { state: "open", note: "Verification is off." };
  if (factory) {
    const open = factory.item.checks.filter((c) => c.state !== "pass" && c.state !== "skipped");
    return factory.item.checks.length > 0 && open.length === 0 && factory.verdictHead === head
      ? { state: "open", note: "The factory's own checks passed." }
      : wait(
          "it is a factory item, and the factory's own checks and review haven't all passed on this head",
        );
  }
  const record = service.db.status();
  if (record.state !== "ok") {
    // An override couldn't be recorded either, so nothing is merged past it.
    return wait(
      `the verification record can't be used (${record.reason}). The owner starts a new one on the Verification page`,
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
  // What a check or a reviewer found is fixed, never merged past.
  const failed = latestPerCheck(service.db.checks({ runId: last.id })).filter(
    (c) => c.state === "fail",
  );
  const found = failed.filter((c) => !COULD_NOT_JUDGE.has(c.cause));
  if (found.length > 0) {
    const names = found.map((c) => `${c.check}${c.detail ? ` (${c.detail.slice(0, 150)})` : ""}`);
    return wait(
      `verification found something on this head: ${names.join("; ")}. Fix it, or let the owner accept the head on the Verification page`,
    );
  }
  const review = storedReviews(service.db, projectId, number)
    .filter((r) => r.headSha === head)
    .at(-1);
  if (review && review.verdict.verdict !== "approve") {
    return wait("verification's reviewer didn't approve this head");
  }
  const broken = (why: string): MergeGate => ({ state: "broken", why, reviewed: !!review });
  const first = onHead[0] ?? last;
  const minutes = Math.floor((at.now.getTime() - Date.parse(first.startedAt)) / 60_000);
  const limit = service.settings.project(projectId).ciPendingMinutes;
  switch (last.state) {
    case "running":
      return minutes >= limit
        ? broken(`verification has run for ${minutes} minutes, past its limit of ${limit}`)
        : wait(`verification of this head is still running (${minutes} of ${limit} minutes)`);
    case "error":
      return onHead.every((r) => r.state === "error") && onHead.length <= ERROR_RETRIES
        ? wait("verification ended in an error and is tried again by itself")
        : broken("verification ended in an error, also when it was tried again");
    case "needs_person":
      return failed.length > 0
        ? broken(`verification couldn't finish: ${failed.map((c) => c.cause).join(", ")}`)
        : wait("verification needs a person: see the Verification page");
    default:
      return wait(`verification of this head ended ${last.state}. Start it again`);
  }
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
