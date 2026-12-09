import {
  type MergeCheck,
  MergeCheckName,
  type VerificationCheckName,
  type VerificationFixRound,
  type VerificationRunFinished,
} from "@codeden/contracts";
import { errorMessage } from "../../services/errors";
import { notAuthorFixable } from "../../services/factory/checks";
import type { ActiveRun } from "./active-run";
import { causeOf } from "./outcome";
import type { VerificationPorts } from "./ports";
import { fixMessage, pmReport, statusText } from "./prompts";
import type { VerificationRecordDb } from "./record-db";
import type { Recorder } from "./recorder";

/**
 * How a run ends (`docs/codeharden-verification-design.md` §3.1): its record, the commit status
 * on its head, a fix round (mode on, rounds left), a person (an inbox item and one message to
 * the PM), and the report a request gets. Nothing here merges anything.
 */
export class RunEnd {
  constructor(
    readonly ports: VerificationPorts,
    readonly recorder: Recorder,
    private readonly db: VerificationRecordDb,
    /** The run is no longer active. */
    private readonly remove: (a: ActiveRun) => void,
    /** The project is in verification mode now (on, and a factory). */
    readonly modeActive: (projectId: string) => boolean,
  ) {}

  async finish(
    a: ActiveRun,
    state: VerificationRunFinished["state"],
    why: string | null,
    checks: readonly MergeCheck[],
  ): Promise<void> {
    const finished = this.recorder.finishRun(a.run, state);
    this.remove(a);
    const { projectId, prNumber, headSha } = a.run;
    const status =
      state === "passed"
        ? "success"
        : state === "failed"
          ? "failure"
          : state === "needs_person"
            ? "pending"
            : null;
    if (status) await this.post(projectId, headSha, status, statusText(state, why ?? undefined));
    if (state === "passed" || state === "failed" || state === "needs_person") {
      this.closeEarlierFix(a, checks, "pushed");
    }
    const requested = a.run.trigger === "request";
    if (state === "needs_person") {
      this.ports.inbox({
        id: `inbox:harden-verify:${projectId}:${prNumber}`,
        projectId,
        prNumber,
        title: `Verification of #${prNumber} needs you`,
        body: why ?? "A check needs a person.",
      });
    }
    // A request gets its one report; the mode tells the PM only when a person is needed.
    if ((requested && state !== "superseded") || (!requested && state === "needs_person")) {
      await this.ports
        .tellPm(projectId, pmReport(finished, checks, why), a.pmSessionId ?? undefined)
        .catch((error: unknown) =>
          this.ports.log(`verification: tell the PM: ${errorMessage(error)}`),
        );
    }
  }

  /** Closed or merged during the run: `abandoned`; a merge before it passed is `merged_unverified`. */
  async closed(a: ActiveRun, merged: boolean): Promise<void> {
    this.closeEarlierFix(a, [], "stopped");
    if (merged) {
      // The checks that hadn't passed (or been skipped) on this run when it merged.
      const done = this.db
        .checks({ runId: a.run.id })
        .filter((c) => c.state === "pass" || c.state === "skipped")
        .map((c) => c.check);
      const notPassed = MergeCheckName.options.filter((name) => !done.includes(name));
      this.recorder.override(
        a.run,
        "merged_unverified",
        notPassed,
        "Merged before verification passed",
      );
    }
    await this.finish(a, "abandoned", merged ? "merged before it was verified" : "closed", []);
  }

  /** Fix rounds this pull request used so far, across its heads, from the record. */
  roundsUsed(projectId: string, prNumber: number): number {
    return this.fixes(projectId, prNumber).filter((f) => f.started.kind === "fix").length;
  }

  private fixes(projectId: string, prNumber: number) {
    const rows = this.db.records({ projectId, kinds: ["fix.started", "fix.finished"] });
    const byId = new Map<
      string,
      { started: VerificationFixRound; finished: VerificationFixRound | null }
    >();
    for (const r of rows) {
      if (r.kind !== "fix.started" && r.kind !== "fix.finished") continue;
      if (r.payload.prNumber !== prNumber) continue;
      if (r.kind === "fix.started") byId.set(r.payload.id, { started: r.payload, finished: null });
      else {
        const known = byId.get(r.payload.id);
        if (known) known.finished = r.payload;
      }
    }
    return [...byId.values()];
  }

  /**
   * A fix round from an earlier head ends with this run: which of its failures turned green here
   * (a correction, recorded from the first run, §3.3).
   */
  private closeEarlierFix(
    a: ActiveRun,
    checks: readonly MergeCheck[],
    outcome: "pushed" | "stopped",
  ): void {
    for (const { started, finished } of this.fixes(a.run.projectId, a.run.prNumber)) {
      if (finished || started.runId === a.run.id) continue;
      const passed = new Set(checks.filter((c) => c.state === "pass").map((c) => c.name));
      this.recorder.fixFinished(a.run.projectId, started, {
        outcome,
        newHead: outcome === "pushed" ? a.run.headSha : null,
        turnedGreen: started.failures
          .map((f) => f.check)
          .filter((c) => passed.has(c as MergeCheck["name"])),
        costUsd: started.fixer.sessionId
          ? this.ports.sessions.cost([started.fixer.sessionId])
          : null,
      });
    }
  }

  async post(
    projectId: string,
    sha: string,
    state: "pending" | "success" | "failure",
    text: string,
  ) {
    try {
      await this.ports.github.postStatus(projectId, sha, state, text);
    } catch (error) {
      this.ports.log(`verification: status on ${sha.slice(0, 7)}: ${errorMessage(error)}`);
    }
  }
}

/**
 * A failed run: a fix round when the mode is on and rounds are left, carrying every failure
 * known now and the reviewer's findings; a person when a failure isn't the author's to fix
 * (no round used) or the rounds ran out; otherwise (a request) just `failed`.
 */
export async function failedAndFixed(end: RunEnd, a: ActiveRun, checks: readonly MergeCheck[]) {
  const { run } = a;
  const failures = checks.filter((c) => c.state === "fail");
  const summary = failures.map((c) => c.name).join(", ");
  if (run.trigger === "request" || !end.modeActive(run.projectId)) {
    return end.finish(a, "failed", `failed: ${summary}`, checks);
  }
  const unfixable = failures.filter((c) => c.escalate || notAuthorFixable(c));
  if (unfixable.length > 0) {
    const why = unfixable.map((c) => `${c.name}: ${c.detail ?? ""}`).join("; ");
    return end.finish(a, "needs_person", why, checks);
  }
  const used = end.roundsUsed(run.projectId, run.prNumber);
  const limit = endTuningLimit(end, a);
  if (used >= limit) {
    return end.finish(
      a,
      "needs_person",
      `${used} of ${limit} fix rounds used; still failing: ${summary}`,
      checks,
    );
  }
  const round = used + 1;
  const ctx = {
    review: a.verdict,
    failedCi: [] as string[],
    ciCauseNames: a.settings.ciCauseNames,
  };
  const message = fixMessage(
    { number: run.prNumber, headBranch: a.pr?.headBranch ?? "" },
    round,
    limit,
    failures.map((c) => ({ check: c.name, cause: causeOf(c, ctx), detail: c.detail ?? "" })),
    a.findings.map((f) => ({ cause: f.cause, path: f.path, text: f.text })),
  );
  const fixer = await startFixer(end, a, message);
  end.recorder.fixStarted(
    run,
    round,
    failures.map((c) => ({ check: c.name as VerificationCheckName, cause: causeOf(c, ctx) })),
    fixer,
  );
  return end.finish(a, "failed", `fix round ${round} of ${limit}: ${summary}`, checks);
}

function endTuningLimit(end: RunEnd, a: ActiveRun): number {
  return end.ports.tuning(a.run.projectId).maxFixAttempts;
}

/**
 * The fixer, chosen by code: the session that opened the pull request when it exists, isn't
 * archived and its provider can work (the message waits while it is in a turn); otherwise a
 * fixer session on the pull request's head branch.
 */
async function startFixer(
  end: RunEnd,
  a: ActiveRun,
  message: string,
): Promise<VerificationFixRound["fixer"]> {
  const sessions = end.ports.sessions;
  const owner = a.owner;
  if (owner && sessions.usable(owner.id)) {
    await sessions.message(owner.id, message);
    return { kind: "owning_session", sessionId: owner.id, provider: owner.provider };
  }
  const id = await sessions.start({
    projectId: a.run.projectId,
    kind: "fix",
    runId: a.run.id,
    prNumber: a.run.prNumber,
    headBranch: a.pr?.headBranch ?? "",
    provider: owner?.provider ?? "auto",
    model: null,
    title: `Fix #${a.run.prNumber}`.slice(0, 200),
    brief: message,
    sandbox: null,
  });
  return { kind: "fixer_session", sessionId: id };
}
