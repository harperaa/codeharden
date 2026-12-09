import type {
  Project,
  ReviewVerdict,
  Session,
  VerificationCause,
  VerificationFinding,
  VerificationProjectSettings,
  VerificationRun,
} from "@codeden/contracts";
import type { VerifyPr } from "./ports";

/**
 * A run in progress, in memory beside its records (`docs/codeharden-verification-design.md`
 * §3.1, "What one run does"). Everything a restart needs is read again: the run from the
 * record, its reviewer by work key, stage 0 and CI from GitHub.
 */
export interface ActiveRun {
  run: VerificationRun;
  project: Project;
  settings: VerificationProjectSettings;
  /** An outside pull request (it failed the ownership test): on request only, read-only review. */
  outside: boolean;
  /** The session that opened it, when it owns it. */
  owner: Session | null;
  /** The owning session's branch tip equals the head (the audit can run in its checkout). */
  ownerAtHead: boolean;
  /** The PM session that asked for it (`verify_pull_request`), for the one report. */
  pmSessionId: string | null;
  pr: VerifyPr | null;
  firstSeenMs: number;
  stage0Done: boolean;
  reviewer: {
    sessionId: string;
    /** The brief was sent (an outside reviewer's only once its place is a sandbox). */
    briefSent: boolean;
    idleSinceMs: number | null;
    nudged: boolean;
  } | null;
  /** Fresh reviewers started after a stall. */
  stalls: number;
  /** Why no reviewer can start now (no provider available); the review waits. */
  reviewerWait: string | null;
  verdict: ReviewVerdict | null;
  findings: VerificationFinding[];
  /** The review goes to a person without a verdict (`no_safe_place`, `reviewer_stalled`). */
  reviewPerson: { cause: VerificationCause; detail: string } | null;
  audit: { ok: boolean; detail: string } | null;
  auditRunning: boolean;
  auditSkipped: string | null;
  /** Checks already recorded on this run. */
  recorded: Set<string>;
  /** When a failure was first seen while the review was still running. */
  failSinceMs: number | null;
  /** Port failures in a row; three end the run `error`. */
  errors: number;
  /** A step is running (one at a time per run). */
  busy: boolean;
}

export function newActive(
  run: VerificationRun,
  project: Project,
  settings: VerificationProjectSettings,
  opts: Pick<ActiveRun, "outside" | "owner" | "ownerAtHead" | "pmSessionId"> & { nowMs: number },
): ActiveRun {
  return {
    run,
    project,
    settings,
    outside: opts.outside,
    owner: opts.owner,
    ownerAtHead: opts.ownerAtHead,
    pmSessionId: opts.pmSessionId,
    pr: null,
    firstSeenMs: opts.nowMs,
    stage0Done: false,
    reviewer: null,
    stalls: 0,
    reviewerWait: null,
    verdict: null,
    findings: [],
    reviewPerson: null,
    audit: null,
    auditRunning: false,
    auditSkipped: null,
    recorded: new Set(),
    failSinceMs: null,
    errors: 0,
    busy: false,
  };
}

/** The work key of a run's reviewer; `verification_submit_review` is offered only to it. */
export const REVIEW_WORK_KEY_PREFIX = "harden:verify:review:";
/** The work key of a fixer session started because the owning session is gone. */
export const FIX_WORK_KEY_PREFIX = "harden:verify:fix:";
