import type { ChecksState, MergeCheck, VerificationCause } from "@codeden/contracts";
import { errorMessage } from "../../services/errors";
import { evaluateChecks } from "../../services/factory/checks";
import type { ActiveRun } from "./active-run";
import { AuditStep } from "./audit-reuse";
import { computeCi, VERIFICATION_STATUS_CONTEXT } from "./ci";
import { ciNotApplicable } from "./ci-applicable";
import { ciConflict } from "./ci-conflict";
import { flakyNote } from "./ci-rerun";
import { ciWithRerun } from "./ci-rerun-step";
import { LocalTests } from "./local-tests";
import { localFlakyNote } from "./local-tests-plan";
import { causeOf, outcomeOf, type RunCheck, wasUnavailable, withSkippedAudit } from "./outcome";
import { confirmedTool, liveAlertUrls, type OutsideReview, toolsReported } from "./outside-review";
import type { PrRead, VerificationPorts } from "./ports";
import { REVIEW_NUDGE } from "./prompts";
import type { VerificationRecordDb } from "./record-db";
import type { Recorder } from "./recorder";
import { DECIDED_BY_VERDICT } from "./reuse";
import { decideReview } from "./review-plan";
import { briefOutsideReviewer, startReviewer } from "./reviewer-start";
import { reviewerFound } from "./reviewer-wait";
import { failedAndFixed, type RunEnd } from "./run-end";
import {
  sizeAllowance,
  takeAllowance,
  tellManagerOfSize,
  withSizeAllowance,
} from "./size-allowance";

/** How long a reviewer whose turn failed is left to its session's own retry. */
const FAILED_REVIEWER_MINUTES = 5;

/**
 * One step of a run on its head (`docs/codeharden-verification-design.md` §3.1, "What one run
 * does"): stage 0 before any model call, then CI, the audit and one reviewer side by side, the
 * factory's `evaluateChecks`, and the run's end (passed, failed with a fix round, a person).
 * Only the review may come from an earlier run (phase 4, `reuse.ts`), and a stored audit failure
 * until the head's own audit is in (phase 4b, `audit-reuse.ts`): stage 0, CI, the audit and the
 * outside tools' alerts are judged on this head in every run, so a pass is always the full run of
 * everything else on the final head.
 */
export class RunDriver {
  constructor(
    private readonly ports: VerificationPorts,
    private readonly recorder: Recorder,
    private readonly end: RunEnd,
    /** The pull request's head moved: the service decides whether the new head gets a run. */
    private readonly headMoved: (projectId: string, number: number) => void,
    private readonly outside: OutsideReview,
    private readonly db: VerificationRecordDb,
    /** The project's confirmed outside review tools now (a person may change them mid-run). */
    private readonly outsideTools: (projectId: string) => readonly string[],
    /** The confirmed local test commands on the head (phase 4b). */
    private readonly localTests: LocalTests = new LocalTests(ports, db),
    /** The audit on the head, with audit reuse (phase 4b). */
    private readonly audit: AuditStep = new AuditStep(ports, db),
  ) {}

  async step(a: ActiveRun): Promise<void> {
    if (a.busy || a.ended) return;
    a.busy = true;
    try {
      await this.advance(a);
      a.errors = 0;
    } catch (error) {
      a.errors += 1;
      this.ports.log(`verification: #${a.run.prNumber}: ${errorMessage(error)}`);
      // Three failed passes end the run `error`; its status stays pending, never success.
      if (a.errors >= 3) await this.end.finish(a, "error", errorMessage(error), []);
    } finally {
      a.busy = false;
    }
  }

  private async advance(a: ActiveRun): Promise<void> {
    const { run } = a;
    const gh = this.ports.github;
    const read = await gh.read(run.projectId, run.prNumber);
    if (read.state !== "open") return this.end.closed(a, read.state === "merged");
    if (read.headSha !== run.headSha) {
      await this.end.finish(a, "superseded", "a new head was pushed", []);
      this.headMoved(run.projectId, run.prNumber);
      return;
    }
    // Retargeted without a push: everything judged against the old base (the diff, stage 0, the
    // review) is dropped and judged again against the branch it targets now.
    if (a.pr && read.baseBranch !== a.baseBranch) await this.rebased(a, read.baseBranch);
    a.baseBranch = read.baseBranch;
    if (!a.pr) {
      const pr = await gh.details(run.projectId, run.prNumber);
      if (a.ended) return;
      // Details of a newer head aren't this run's; the next step sees the push.
      if (pr.headSha !== run.headSha) return;
      a.pr = pr;
      if (a.storedVerdictDiffKey !== undefined) {
        // A verdict stored before a restart stands only for the diff it judged: unknown, or
        // another (the pull request was retargeted meanwhile), and the review is done again.
        const kept = a.storedVerdictDiffKey !== null && a.storedVerdictDiffKey === pr.diffKey;
        if (!kept) a.verdict = null;
        a.storedVerdictDiffKey = undefined;
      }
    }
    const nowMs = this.ports.now().getTime();
    const tuning = this.ports.tuning(run.projectId);
    const allowed = sizeAllowance(this.db, {
      projectId: run.projectId,
      prNumber: run.prNumber,
      sessionId: a.owner?.id ?? null,
    });
    const evaluate = (
      checks: ChecksState,
      failed: string[],
      evidence: { screenshots: boolean; testOutput: boolean } | null,
    ) => {
      const pr = { ...(a.pr as NonNullable<ActiveRun["pr"]>), checks, failedChecks: failed };
      const result = evaluateChecks({
        pr,
        issueTitle: null,
        review: a.verdict,
        approvedHead: a.verdict ? run.headSha : null,
        reviewer: run.reviewerUsed?.provider ?? null,
        // Null, so a docs-only change is reviewed too: nothing the factory checks is skipped.
        type: null,
        evidence: evidence ? evidence.screenshots : null,
        testOutput: evidence ? evidence.testOutput : null,
        audit: a.audit,
        auditConfigured: tuning.auditCommand !== null,
        ciTimedOut: nowMs - a.firstSeenMs >= this.ports.ciGraceMs,
        limits: a.project.factoryLimits,
        tuning,
        // `withSizeAllowance` says who allowed it, and up to which size.
        largeChange: null,
        revert: false,
        areas: this.ports.areas(run.projectId),
        now: this.ports.now().toISOString(),
      });
      return withSizeAllowance(result.checks, pr, tuning, allowed);
    };

    // Stage 0: protected paths and size stop the run before any model call.
    if (!a.stage0Done) {
      takeAllowance({ ports: this.ports, db: this.db }, a, allowed);
      const first = evaluate("pending", [], null);
      const stops = first.filter(
        (c) => (c.name === "protected_paths" || c.name === "size") && c.state === "fail",
      );
      if (stops.length > 0) {
        for (const c of first.filter((c) => c.name === "protected_paths" || c.name === "size")) {
          this.record(a, c, []);
        }
        const why = stops.map((c) => c.detail ?? c.name).join("; ");
        // One that is only too large goes to the project's manager, not to a person.
        const told = await tellManagerOfSize(this.ports, a, stops);
        return this.end.finish(a, told ? "failed" : "needs_person", why, first);
      }
      a.stage0Done = true;
    }

    await this.reviewer(a, read, nowMs);
    if (a.ended) return;
    // On exactly the run's head, in a checkout made for it (never a session's working tree);
    // a stored failure with the same dependency files may fail `security` sooner (phase 4b).
    this.audit.kick(a, tuning.auditCommand);
    this.localTests.kick(a);

    const head = await gh.headChecks(run.projectId, run.headSha);
    if (a.ended) return;
    const others = head.statuses.filter((t) => t.context !== VERIFICATION_STATUS_CONTEXT);
    if (head.runs.length + others.length > 0) await this.end.status.hasCi(run);
    // A listed check whose workflow's path or branch filter keeps it off this pull request.
    const notApplicable = await ciNotApplicable(this.ports, a, head);
    if (a.ended) return;
    const computed = computeCi({
      ...head,
      listed: a.settings.ciChecks?.names ?? null,
      listedSource: a.settings.ciChecks?.source ?? null,
      listedAppIds: a.settings.ciChecks?.appIds ?? null,
      notApplicable,
      firstSeenMs: a.firstSeenMs,
      nowMs,
      graceMs: this.ports.ciGraceMs,
      pendingMinutes: a.settings.ciPendingMinutes,
    });
    if (a.ended) return;
    // One re-run of CI's failed jobs per head (phase 4b): pending while it runs, flaky if it passes.
    const { ci, flaky } = await ciWithRerun(this.ports, a, computed, head, nowMs);
    // GitHub starts no CI on a pull request that conflicts: its author resolves that.
    const conflict = await ciConflict(this.ports, a, ci, nowMs);
    const evidence = await gh.evidence(run.projectId, run.prNumber);
    // Superseded or let go while GitHub answered: nothing more of this run is recorded or sent.
    if (a.ended) return;
    // Confirmed outside review tools (phase 2b): their findings on this head ride in a fix round;
    // a high or critical code scanning alert fails `security`.
    // Read now, not from the run's start: a tool a person unconfirmed mid-run no longer counts.
    // Asked after GitHub's answer; comparisons of older findings' lines never hold the step.
    const { read: outside, names: tools } = await this.outside.sync(
      run,
      () => this.outsideTools(run.projectId),
      false,
      () => !a.ended,
    );
    if (a.ended) return;
    // Each source is read on its own, and the run's record names the one that couldn't be. Without
    // the alerts `security` can't be judged: the step fails (three in a row end the run `error`,
    // its status never success). Without the threads it goes on: a tool's comment never fails a
    // run, and one read later is listed for a person.
    a.outsideUnread = outside.unread.map((u) => u.source);
    const scanning = outside.unread.find((u) => u.source === "code_scanning");
    // No tool confirmed any more (a person unconfirmed the last one while GitHub answered): no
    // alert needs reading, as when none was confirmed at the start.
    if (scanning && tools.length > 0) {
      throw new Error(`code scanning alerts couldn't be read: ${scanning.error}`);
    }
    // An alert is judged by GitHub's current answer for the pull request's ref: one still open
    // there is open on this head, whichever head it was first recorded on (the finding keeps that
    // head as where it came from). The run's report names the same set.
    const liveAlerts = liveAlertUrls(outside, tools);
    a.liveAlerts = liveAlerts;
    const openOutside = this.db
      .findings({ projectId: run.projectId, prNumber: run.prNumber })
      .filter(
        (f) =>
          f.source === "outside_review" &&
          confirmedTool(tools, [f.tool]) !== null &&
          f.state !== "addressed" &&
          f.state !== "dismissed" &&
          ((f.url !== null && liveAlerts.has(f.url)) ||
            (f.headSha === run.headSha && f.state === "open")),
      );
    // Judged on GitHub's severity now: an alert raised to high or critical fails `security`.
    const severityNow = new Map(outside.alerts.map((x) => [x.url, x.severity]));
    const high = openOutside.filter((f) => this.outside.isHighNow(f));
    let merge = evaluate(ci.state, ci.failed, evidence);
    if (a.auditSkipped) ({ checks: merge } = withSkippedAudit(merge, a.verdict, a.auditSkipped));
    const checks: RunCheck[] = merge.map((c): MergeCheck => {
      if (c.name === "security" && high.length > 0) {
        const named = high.map((f) =>
          `${f.tool} ${f.ruleId ?? ""} (${(f.url && severityNow.get(f.url)) ?? f.severity})`.trim(),
        );
        // Beside what the check already said (the audit's or the reviewer's), never instead of it.
        const scan = `Code scanning: ${named.join("; ")}`;
        return { ...c, state: "fail", detail: c.detail ? `${scan}; ${c.detail}` : scan };
      }
      if (c.name === "ci" && conflict) return { ...c, ...conflict };
      if (c.name === "ci" && c.state === "pending" && ci.pendingWhy) {
        if (!ci.person) return { ...c, detail: ci.pendingWhy };
        // A check that failed is the author's to fix, whatever else never reported.
        return ci.failed.length > 0
          ? { ...c, state: "fail", detail: `CI failed: ${ci.failed.join(", ")}. ${ci.pendingWhy}` }
          : { ...c, state: "fail", escalate: true, detail: ci.person.detail };
      }
      if (c.name === "review" && a.reviewPerson && !a.verdict) {
        return { ...c, state: "fail", escalate: true, detail: a.reviewPerson.detail };
      }
      return c;
    });
    // The confirmed local tests (phase 4b), beside CI. With no CI check run (`ci` skipped), a
    // head whose local tests couldn't run either has no test result at all: a person decides.
    const local = this.localTests.check(a);
    if (local) {
      const noCi = checks.some((c) => c.name === "ci" && c.state === "skipped");
      checks.push(
        noCi && local.state === "skipped"
          ? {
              ...local,
              state: "fail",
              escalate: true,
              detail: `No CI check ran and the local tests couldn't run on this head (${local.detail})`,
            }
          : local,
      );
    }
    const localFlaky = a.local.result?.state === "pass" ? a.local.result.flaky : [];
    for (const c of checks) this.record(a, c, ci.failed, ci.person?.cause, flaky, localFlaky);
    const outcome = outcomeOf(checks);
    if (outcome === "escalate") {
      const asks = checks.filter((c) => c.escalate);
      const reasons = asks.map((c) => `${c.name}: ${c.detail ?? ""}`).join("; ");
      if (!asks.every((c) => wasUnavailable(c, a, ci.failed))) {
        return this.end.finish(a, "needs_person", reasons, checks);
      }
      // Only what would have judged it was missing. A failure found beside that is still fixed.
      if (checks.every((c) => c.state !== "fail" || wasUnavailable(c, a, ci.failed))) {
        return this.end.finish(a, "not_verified", reasons, checks);
      }
    }
    if (outcome === "pass") {
      // An outside finding on an otherwise passing run starts no round: it is listed for a person.
      this.outside.listForPerson(run);
      // A flaky pass is never a plain one: the status names it ("Verified; 1 flaky CI job recorded").
      const notes = [flakyNote(flaky), localFlakyNote(localFlaky)].filter((n) => n !== null);
      return this.end.finish(a, "passed", notes.length ? notes.join("; ") : null, checks);
    }
    if (outcome === "pending") return;
    // A failure while the review still runs, or before the confirmed outside tools reported on the
    // head, waits (up to `waitForReviewMinutes`), so one round carries everything known.
    const reviewOpen = !a.verdict && !a.reviewPerson;
    const toolsOpen = !toolsReported(tools, run.headSha, head, outside.comments);
    a.failSinceMs ??= nowMs;
    if (
      (reviewOpen || toolsOpen) &&
      nowMs - a.failSinceMs < a.settings.waitForReviewMinutes * 60_000
    )
      return;
    return failedAndFixed(this.end, a, checks, ci.failed, openOutside);
  }

  /**
   * Record a check once it is decided (pass, fail or skipped), and again whenever its result
   * changes (CI that passed, then failed); an unchanged result isn't recorded twice. It counts as
   * recorded only once its record was written, so a refused write is tried again next step.
   */
  private record(
    a: ActiveRun,
    c: RunCheck,
    failedCi: readonly string[],
    ciPersonCause?: VerificationCause,
    /** CI's flaky job names when it passed only on its re-run (phase 4b). */
    flakyCi: readonly string[] = [],
    /** The local tests' flaky files when they passed only on their retry (phase 4b). */
    flakyLocal: readonly string[] = [],
  ): void {
    // `security` failed on a stored audit's failure (phase 4b) until this head's audit is in: a
    // failure of the head's own audit after it is recorded again, as this head's result.
    const auditReused = c.name === "security" && c.state === "fail" ? a.auditReused : null;
    const seen = auditReused ? `${c.state}:reused` : c.state;
    // The review is decided by a verdict or a person, never by a check that is still waiting.
    if (a.ended || c.state === "pending" || a.recorded.get(c.name) === seen) return;
    const reviewer = a.run.reviewerUsed;
    const byModel = c.name === "review" || c.name === "tests";
    // A reused verdict decides `review` and `tests` (phase 4); every other check ran here.
    const plan = a.review?.plan;
    const reused =
      c.name === "security"
        ? auditReused
        : plan?.kind === "reuse" && c.name !== "local_tests" && DECIDED_BY_VERDICT.has(c.name)
          ? { fromRunId: plan.from.runId, inputKey: plan.from.inputKey }
          : null;
    // No CI and no local test result: as when CI never started, nothing the author can fix.
    const cause: VerificationCause | null =
      c.name === "ci" && c.escalate && ciPersonCause
        ? ciPersonCause
        : c.name === "local_tests" && c.escalate
          ? "ci_not_started"
          : c.name === "review" && c.escalate && a.reviewPerson
            ? a.reviewPerson.cause
            : causeOf(c, { review: a.verdict, failedCi, ciCauseNames: a.settings.ciCauseNames });
    this.recorder.check(a.run, c, {
      cause,
      startedAt: a.run.startedAt,
      auditSkipped: a.auditSkipped,
      inputKey:
        c.name === "review" && a.review
          ? a.review.inputKey
          : c.name === "security"
            ? (a.auditKey ?? "")
            : "",
      reused,
      flakyItems:
        c.state !== "pass"
          ? []
          : c.name === "ci"
            ? flakyCi
            : c.name === "local_tests"
              ? flakyLocal
              : [],
      costUsd:
        c.name === "review" && a.reviewer && !reused
          ? this.ports.sessions.cost([a.reviewer.sessionId])
          : null,
      actor:
        byModel && reviewer && a.verdict
          ? {
              kind: "model",
              provider: reviewer.provider,
              ...(reviewer.model ? { model: reviewer.model } : {}),
              ...(a.reviewer && !reused ? { sessionId: a.reviewer.sessionId } : {}),
              crossProvider: reviewer.provider !== a.owner?.provider,
            }
          : { kind: c.name === "ci" ? "ci" : c.escalate && byModel ? "person" : "code" },
    });
    a.recorded.set(c.name, seen);
  }

  /**
   * Decide how the run is reviewed (a stored verdict reused, a delta or a whole review), start
   * the reviewer, send an outside reviewer its brief once its place is a sandbox, and handle a
   * stall.
   */
  private async reviewer(a: ActiveRun, read: PrRead, nowMs: number): Promise<void> {
    const sessions = this.ports.sessions;
    if (a.verdict || a.reviewPerson) return;
    if (!a.reviewer && !a.review) {
      const review = await decideReview(this.ports, this.db, a);
      if (a.ended) return;
      a.review = review;
      const { plan } = review;
      if (plan.kind !== "whole") {
        // Not a full run any more: the verdict (or the base of the delta) is an earlier review's.
        // Every other check is still judged on this head, in this run.
        a.run = { ...a.run, full: false };
      }
      if (plan.kind === "reuse") {
        this.ports.log(
          `verification: #${a.run.prNumber}: the review of ${plan.from.headSha.slice(0, 7)} stands (${plan.why})`,
        );
        a.verdict = plan.from.verdict;
        a.run = { ...a.run, reviewerUsed: plan.from.reviewer ?? a.run.reviewerUsed };
        return;
      }
    }
    if (!a.reviewer) return startReviewer(this.ports, a, read);
    const r = a.reviewer;
    if (!r.briefSent) return briefOutsideReviewer(this.ports, a, r, nowMs);
    if (!sessions.idle(r.sessionId)) {
      r.idleSinceMs = null;
      return;
    }
    r.idleSinceMs ??= nowMs;
    // One that failed won't answer a nudge: it is replaced once its own retry had time to run.
    const failure = sessions.failure(r.sessionId);
    const wait = failure === null ? a.settings.stallMinutes : FAILED_REVIEWER_MINUTES;
    if (nowMs - r.idleSinceMs < Math.min(wait, a.settings.stallMinutes) * 60_000) return;
    if (!r.nudged && failure === null) {
      await sessions.message(r.sessionId, REVIEW_NUDGE);
      r.nudged = true;
      r.idleSinceMs = null;
      return;
    }
    await sessions.stop(r.sessionId);
    a.stalls += 1;
    a.reviewer = null;
    if (a.stalls >= 2) {
      a.reviewPerson = {
        cause: "reviewer_stalled",
        detail: `Two reviewers stopped without a verdict${failure ? ` (the last one failed: ${failure.slice(0, 200)})` : ""}, so it wasn't reviewed`,
      };
    }
  }

  /**
   * The pull request now targets `base`: its details, stage 0, the verdict and its findings were
   * for the old comparison. They are dropped, the reviewer is stopped (a late verdict is then
   * refused: it isn't the run's reviewer), and the next pass reads, checks and reviews again.
   * The audit stays: it judged the head's own commit, which didn't change.
   */
  private async rebased(a: ActiveRun, base: string): Promise<void> {
    this.ports.log(
      `verification: #${a.run.prNumber} now targets ${base}: its checks and review start again`,
    );
    const r = a.reviewer;
    a.reviewer = null;
    a.pr = null;
    a.stage0Done = false;
    a.verdict = null;
    a.review = null;
    a.findings = [];
    a.reviewPerson = null;
    a.stalls = 0;
    reviewerFound(a);
    a.failSinceMs = null;
    if (r) {
      await this.ports.sessions
        .stop(r.sessionId)
        .catch((error: unknown) =>
          this.ports.log(`verification: stop the reviewer: ${errorMessage(error)}`),
        );
    }
  }
}
