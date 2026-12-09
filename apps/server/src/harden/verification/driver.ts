import type { ChecksState, MergeCheck, VerificationCause } from "@codeden/contracts";
import { errorMessage } from "../../services/errors";
import { evaluateChecks } from "../../services/factory/checks";
import { baseBranchOf } from "../../services/factory/context";
import type { ActiveRun } from "./active-run";
import { computeCi } from "./ci";
import { causeOf, outcomeOf, withSkippedAudit } from "./outcome";
import type { VerificationPorts } from "./ports";
import { outsideReviewerBrief, REVIEW_NUDGE, reviewerBrief } from "./prompts";
import type { Recorder } from "./recorder";
import { failedAndFixed, type RunEnd } from "./run-end";

/**
 * One step of a run on its head (`docs/codeharden-verification-design.md` §3.1, "What one run
 * does"): stage 0 before any model call, then CI, the audit and one reviewer side by side, the
 * factory's `evaluateChecks`, and the run's end (passed, failed with a fix round, a person).
 * Every run is full: nothing is reused before phase 4.
 */
export class RunDriver {
  constructor(
    private readonly ports: VerificationPorts,
    private readonly recorder: Recorder,
    private readonly end: RunEnd,
    /** The pull request's head moved: the service decides whether the new head gets a run. */
    private readonly headMoved: (projectId: string, number: number) => void,
  ) {}

  async step(a: ActiveRun): Promise<void> {
    if (a.busy) return;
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
    a.pr ??= await gh.details(run.projectId, run.prNumber);
    const nowMs = this.ports.now().getTime();
    const tuning = this.ports.tuning(run.projectId);
    const evaluate = (
      checks: ChecksState,
      failed: string[],
      evidence: { screenshots: boolean; testOutput: boolean } | null,
    ) =>
      evaluateChecks({
        pr: { ...(a.pr as NonNullable<ActiveRun["pr"]>), checks, failedChecks: failed },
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
        largeChange: null,
        revert: false,
        areas: this.ports.areas(run.projectId),
        now: this.ports.now().toISOString(),
      });

    // Stage 0: protected paths and size stop the run before any model call.
    if (!a.stage0Done) {
      const first = evaluate("pending", [], null).checks;
      const stops = first.filter(
        (c) => (c.name === "protected_paths" || c.name === "size") && c.state === "fail",
      );
      if (stops.length > 0) {
        for (const c of first.filter((c) => c.name === "protected_paths" || c.name === "size")) {
          this.record(a, c, []);
        }
        const why = stops.map((c) => c.detail ?? c.name).join("; ");
        return this.end.finish(a, "needs_person", why, first);
      }
      a.stage0Done = true;
    }

    await this.reviewer(a, nowMs);
    this.audit(a, tuning.auditCommand);

    const head = await gh.headChecks(run.projectId, run.headSha);
    const ci = computeCi({
      ...head,
      listed: a.settings.ciChecks?.names ?? null,
      firstSeenMs: a.firstSeenMs,
      nowMs,
      graceMs: this.ports.ciGraceMs,
      pendingMinutes: a.settings.ciPendingMinutes,
    });
    const evidence = await gh.evidence(run.projectId, run.prNumber);
    let { checks } = evaluate(ci.state, ci.failed, evidence);
    if (a.auditSkipped) ({ checks } = withSkippedAudit(checks, a.verdict, a.auditSkipped));
    checks = checks.map((c): MergeCheck => {
      if (c.name === "ci" && c.state === "pending" && ci.pendingWhy) {
        return ci.person
          ? { ...c, state: "fail", escalate: true, detail: ci.person.detail }
          : { ...c, detail: ci.pendingWhy };
      }
      if (c.name === "review" && a.reviewPerson && !a.verdict) {
        return { ...c, state: "fail", escalate: true, detail: a.reviewPerson.detail };
      }
      return c;
    });
    for (const c of checks) this.record(a, c, ci.failed, ci.person?.cause);
    const outcome = outcomeOf(checks);
    if (outcome === "escalate") {
      const why = checks.filter((c) => c.escalate).map((c) => `${c.name}: ${c.detail ?? ""}`);
      return this.end.finish(a, "needs_person", why.join("; "), checks);
    }
    if (outcome === "pass") return this.end.finish(a, "passed", null, checks);
    if (outcome === "pending") return;
    // A failure while the review still runs waits for the verdict (up to `waitForReviewMinutes`),
    // so one round carries CI's failures and the review's findings together.
    const reviewOpen = !a.verdict && !a.reviewPerson;
    a.failSinceMs ??= nowMs;
    if (reviewOpen && nowMs - a.failSinceMs < a.settings.waitForReviewMinutes * 60_000) return;
    return failedAndFixed(this.end, a, checks);
  }

  /** Record a check once it is decided (pass, fail or skipped); once per check per run. */
  private record(
    a: ActiveRun,
    c: MergeCheck,
    failedCi: readonly string[],
    ciPersonCause?: VerificationCause,
  ): void {
    if (c.state === "pending" || a.recorded.has(c.name)) return;
    // The review is decided by a verdict or a person, never by a check that is still waiting.
    a.recorded.add(c.name);
    const reviewer = a.run.reviewerUsed;
    const byModel = c.name === "review" || c.name === "tests";
    const cause =
      c.name === "ci" && c.escalate && ciPersonCause
        ? ciPersonCause
        : c.name === "review" && c.escalate && a.reviewPerson
          ? a.reviewPerson.cause
          : causeOf(c, { review: a.verdict, failedCi, ciCauseNames: a.settings.ciCauseNames });
    this.recorder.check(a.run, c, {
      cause,
      startedAt: a.run.startedAt,
      auditSkipped: a.auditSkipped,
      costUsd:
        c.name === "review" && a.reviewer ? this.ports.sessions.cost([a.reviewer.sessionId]) : null,
      actor:
        byModel && reviewer && a.verdict
          ? {
              kind: "model",
              provider: reviewer.provider,
              ...(reviewer.model ? { model: reviewer.model } : {}),
              ...(a.reviewer ? { sessionId: a.reviewer.sessionId } : {}),
              crossProvider: reviewer.provider !== a.owner?.provider,
            }
          : { kind: c.name === "ci" ? "ci" : c.escalate && byModel ? "person" : "code" },
    });
  }

  /** Start the reviewer, send an outside reviewer its brief once its place is a sandbox, and handle a stall. */
  private async reviewer(a: ActiveRun, nowMs: number): Promise<void> {
    const sessions = this.ports.sessions;
    if (a.verdict || a.reviewPerson) return;
    if (!a.reviewer) {
      const used = a.run.reviewerUsed;
      if (!used) {
        a.reviewerWait = "no review provider is available";
        return;
      }
      const pr = a.pr as NonNullable<ActiveRun["pr"]>;
      const sandbox = a.outside ? sessions.sandboxFor(a.run.projectId) : null;
      if (a.outside && !sandbox) {
        a.reviewPerson = {
          cause: "no_safe_place",
          detail:
            "An outside pull request is reviewed only in a sandbox, and no sandbox backend is set up: a person reviews it",
        };
        return;
      }
      const id = await sessions.start({
        projectId: a.run.projectId,
        kind: "review",
        runId: a.run.id,
        prNumber: a.run.prNumber,
        headBranch: pr.headBranch,
        provider: used.provider,
        model: used.model,
        title: `Verify #${a.run.prNumber}: ${pr.title}`.slice(0, 200),
        brief: a.outside
          ? null
          : reviewerBrief({ ...pr, number: a.run.prNumber, baseBranch: baseBranchOf(a.project) }),
        sandbox,
      });
      a.reviewer = { sessionId: id, briefSent: !a.outside, idleSinceMs: null, nudged: false };
      return;
    }
    const r = a.reviewer;
    if (!r.briefSent) {
      // An outside reviewer gets its first message only once its place reads as a sandbox.
      const place = sessions.place(r.sessionId);
      if (place === "sandbox") {
        await sessions.message(
          r.sessionId,
          outsideReviewerBrief({
            number: a.run.prNumber,
            title: a.pr?.title ?? "",
            baseBranch: baseBranchOf(a.project),
          }),
        );
        r.briefSent = true;
      } else if (place === "local") {
        await sessions.stop(r.sessionId);
        a.reviewPerson = {
          cause: "no_safe_place",
          detail:
            "The outside pull request's reviewer wasn't in a sandbox, so it was stopped: a person reviews it",
        };
      }
      return;
    }
    if (!sessions.idle(r.sessionId)) {
      r.idleSinceMs = null;
      return;
    }
    r.idleSinceMs ??= nowMs;
    if (nowMs - r.idleSinceMs < a.settings.stallMinutes * 60_000) return;
    if (!r.nudged) {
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
        detail: "Two reviewers stopped without a verdict: a person reviews it",
      };
    }
  }

  /**
   * The audit, in the owning session's checkout on this computer when it holds the head; skipped
   * with the reason otherwise (an outside pull request's dependencies are never installed here).
   */
  private audit(a: ActiveRun, command: string | null): void {
    if (!command || a.audit || a.auditRunning || a.auditSkipped) return;
    const cwd = a.owner?.worktreePath ?? null;
    if (a.outside) {
      a.auditSkipped = "an outside pull request: its dependencies aren't installed here";
      return;
    }
    if (!cwd || !a.ownerAtHead || this.ports.sessions.place(a.owner?.id ?? "") === "sandbox") {
      a.auditSkipped = "the head's checkout isn't on this computer";
      return;
    }
    a.auditRunning = true;
    void this.ports
      .audit(command, cwd)
      .then((result) => {
        a.audit = result;
      })
      .catch((error: unknown) => {
        a.audit = { ok: false, detail: errorMessage(error) };
      })
      .finally(() => {
        a.auditRunning = false;
      });
  }
}
