import type {
  Project,
  ReviewVerdict,
  Session,
  VerificationCause,
  VerificationFinding,
  VerificationOutsideSource,
  VerificationProjectSettings,
  VerificationReuse,
} from "@codeden/contracts";
import type { WorkflowFile } from "./ci-filters";
import type { CiRerunAsked } from "./ci-rerun";
import { type LocalTestsState, newLocalTestsState } from "./local-tests";
import type { VerifyPr } from "./ports";
import type { PrRun } from "./record-db";
import type { RunReview } from "./review-plan";

/**
 * A run in progress, in memory beside its records (`docs/codeharden-verification-design.md`
 * §3.1, "What one run does"). Everything a restart needs is read again: the run from the
 * record, its reviewer by work key, stage 0 and CI from GitHub.
 */
export interface ActiveRun {
  run: PrRun;
  project: Project;
  settings: VerificationProjectSettings;
  /** An outside pull request (it failed the ownership test): on request only, read-only review. */
  outside: boolean;
  /** The session that opened it, when it owns it. */
  owner: Session | null;
  /**
   * Who asked for it (`verify_pull_request`): each gets one report when it ends. A PM session's
   * id, or null for "the project's PM"; a request that joins the run adds itself once.
   */
  requesters: Array<string | null>;
  /** The branch the pull request targets, as GitHub last said: both reviewer briefs name it. */
  baseBranch: string;
  pr: VerifyPr | null;
  firstSeenMs: number;
  stage0Done: boolean;
  reviewer: {
    sessionId: string;
    /** The brief was sent (an outside reviewer's only once its place is a sandbox). */
    briefSent: boolean;
    idleSinceMs: number | null;
    nudged: boolean;
    /**
     * The head is in a fork: the reviewer started on the base branch and is moved onto the head
     * (`fetchPrHead`) in its sandbox before its brief; `fetched` once that was confirmed.
     */
    fork?: { fetched: boolean };
    /** When an outside reviewer was started: it must be ready for its brief within a deadline. */
    startedMs?: number;
  } | null;
  /** Fresh reviewers started after a stall. */
  stalls: number;
  /** Why no reviewer can start now (no provider available); the review waits. */
  reviewerWait: string | null;
  /** Since when it has waited for one (`reviewer-wait.ts`); null while it doesn't. */
  reviewerWaitSinceMs: number | null;
  /**
   * How this run is reviewed (phase 4): a stored verdict reused, a delta review or a whole one.
   * Decided once before any reviewer starts; null until then, and again after a retarget.
   */
  review: RunReview | null;
  /**
   * After a restart, the diff key the stored verdict of this run was given for: it is kept only
   * while the pull request's diff key is still that (a retarget, or an unknown key, drops it).
   * Undefined when the verdict didn't come from the record.
   */
  storedVerdictDiffKey?: string | null;
  verdict: ReviewVerdict | null;
  findings: VerificationFinding[];
  /** The review goes to a person without a verdict (`no_safe_place`, `reviewer_stalled`, `provider_unavailable`). */
  reviewPerson: { cause: VerificationCause; detail: string } | null;
  audit: { ok: boolean; detail: string } | null;
  auditRunning: boolean;
  auditSkipped: string | null;
  /**
   * Set while `audit` is a stored failure with the same input key (phase 4b, `audit-reuse.ts`),
   * until this head's own audit is in; null otherwise.
   */
  auditReused: VerificationReuse | null;
  /** The head's audit input key, recorded with `security`; null while unknown. */
  auditKey: string | null;
  /** The run's local tests (phase 4b, `local-tests.ts`); untouched while none is confirmed. */
  local: LocalTestsState;
  /**
   * Each check's last recorded state on this run, set only once its record was written: an
   * unchanged result isn't recorded twice, a changed one is.
   */
  recorded: Map<string, string>;
  /**
   * The re-run of CI's failed jobs this run asked for on its head (phase 4b, `ci-rerun.ts`); null
   * until it asks. After a restart GitHub's attempt numbers say whether one happened.
   */
  ciRerun: CiRerunAsked | null;
  /**
   * The workflow files at the head and at the base branch, read for the CI checks' path and
   * branch filters (`ci-applicable.ts`) against `base`; the base branch's only for an outside
   * pull request; null until read.
   */
  ciWorkflows: { base: string; refs: WorkflowFile[][] } | null;
  /** When a failure was first seen while the review was still running. */
  failSinceMs: number | null;
  /** Port failures in a row; three end the run `error`. */
  errors: number;
  /** The outside review sources the last step couldn't read; recorded when the run ends. */
  outsideUnread: VerificationOutsideSource[];
  /**
   * GitHub's open alerts of the confirmed tools at the last step, by link (`liveAlertUrls`): the
   * set the security check judged, which the run's report names too.
   */
  liveAlerts: Set<string>;
  /** A step is running (one at a time per run). */
  busy: boolean;
  /**
   * The run ended (or its record was set aside): a step still in flight records nothing more,
   * and a reviewer whose start was pending is stopped as soon as its start returns.
   */
  ended: boolean;
}

export function newActive(
  run: PrRun,
  project: Project,
  settings: VerificationProjectSettings,
  opts: Pick<ActiveRun, "outside" | "owner" | "requesters" | "baseBranch"> & { nowMs: number },
): ActiveRun {
  return {
    run,
    project,
    settings,
    outside: opts.outside,
    owner: opts.owner,
    requesters: opts.requesters,
    baseBranch: opts.baseBranch,
    pr: null,
    firstSeenMs: opts.nowMs,
    stage0Done: false,
    reviewer: null,
    stalls: 0,
    reviewerWait: null,
    reviewerWaitSinceMs: null,
    review: null,
    verdict: null,
    findings: [],
    reviewPerson: null,
    audit: null,
    auditRunning: false,
    auditSkipped: null,
    auditReused: null,
    auditKey: null,
    local: newLocalTestsState(),
    recorded: new Map(),
    ciRerun: null,
    ciWorkflows: null,
    failSinceMs: null,
    errors: 0,
    outsideUnread: [],
    liveAlerts: new Set(),
    busy: false,
    ended: false,
  };
}

/** Add a requester once (the same PM asking twice still gets one report). */
export function addRequester(a: ActiveRun, sessionId: string | null): void {
  if (!a.requesters.includes(sessionId)) a.requesters.push(sessionId);
}

/** The work key of a run's reviewer; `verification_submit_review` is offered only to it. */
export const REVIEW_WORK_KEY_PREFIX = "harden:verify:review:";
/** The work key of a fixer session started because the owning session is gone. */
export const FIX_WORK_KEY_PREFIX = "harden:verify:fix:";
