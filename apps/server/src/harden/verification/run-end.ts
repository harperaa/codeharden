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
import { latestPerCheck, type VerificationRecordDb } from "./record-db";
import type { Recorder } from "./recorder";
import type { StatusOutbox } from "./status-outbox";

/**
 * How a run ends (`docs/codeharden-verification-design.md` §3.1): its record, the commit status
 * on its head, a fix round (mode on, rounds left), a person (an inbox item and one message to
 * the PM), and the report each requester gets. Nothing here merges anything.
 */
export class RunEnd {
  constructor(
    readonly ports: VerificationPorts,
    readonly recorder: Recorder,
    private readonly db: VerificationRecordDb,
    readonly status: StatusOutbox,
    /** The run is no longer active, and how it ended. */
    private readonly remove: (a: ActiveRun, state: VerificationRunFinished["state"]) => void,
    /** The project is in verification mode now (on, and a factory). */
    readonly modeActive: (projectId: string) => boolean,
  ) {}

  async finish(
    a: ActiveRun,
    state: VerificationRunFinished["state"],
    why: string | null,
    checks: readonly MergeCheck[],
  ): Promise<void> {
    // Once: a second end (a step and an event at the same moment) does nothing.
    if (a.ended) return;
    const finished = this.recorder.finishRun(a.run, state);
    a.ended = true;
    this.remove(a, state);
    // No reviewer outlives its run: its work isn't wanted any more, and a late verdict is
    // refused (the run isn't active). One whose start is still pending is stopped by the driver
    // as soon as its start returns (`ended`).
    if (a.reviewer) {
      await this.ports.sessions
        .stop(a.reviewer.sessionId)
        .catch((error: unknown) =>
          this.ports.log(`verification: stop the reviewer: ${errorMessage(error)}`),
        );
    }
    const status =
      state === "passed"
        ? "success"
        : state === "failed"
          ? "failure"
          : state === "needs_person"
            ? "pending"
            : null;
    if (status) await this.status.post(a.run, status, statusText(state, why ?? undefined));
    if (state === "passed" || state === "failed" || state === "needs_person") {
      this.closeEarlierFix(a, checks, "pushed");
    }
    const { projectId, prNumber } = a.run;
    if (state === "needs_person") {
      this.ports.inbox({
        id: `inbox:harden-verify:${projectId}:${prNumber}`,
        projectId,
        prNumber,
        title: `Verification of #${prNumber} needs you`,
        body: why ?? "A check needs a person.",
      });
    }
    // Each requester gets its one report (a request that joined a mode run included); without
    // one, the mode tells the PM only when a person is needed.
    const to: Array<string | null> =
      a.requesters.length > 0
        ? state === "superseded"
          ? []
          : a.requesters
        : state === "needs_person"
          ? [null]
          : [];
    for (const sessionId of to) {
      await this.ports
        .tellPm(projectId, pmReport(finished, checks, why), sessionId ?? undefined)
        .catch((error: unknown) =>
          this.ports.log(`verification: tell the PM: ${errorMessage(error)}`),
        );
    }
  }

  /** Closed or merged during the run: `abandoned`; a merge before it passed is `merged_unverified`. */
  async closed(a: ActiveRun, merged: boolean): Promise<void> {
    if (a.ended) return;
    this.closeEarlierFix(a, [], "stopped");
    if (merged) {
      this.recorder.override(
        a.run,
        "merged_unverified",
        notPassedOn(this.db, a.run.id),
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
   * (a correction, recorded from the first run, §3.3). "Pushed" needs a new head: a run on the
   * head the round started from (a request before the fixer pushed) leaves the round open.
   */
  private closeEarlierFix(
    a: ActiveRun,
    checks: readonly MergeCheck[],
    outcome: "pushed" | "stopped",
  ): void {
    const runs = this.db.runs({ projectId: a.run.projectId, prNumber: a.run.prNumber });
    for (const { started, finished } of this.fixes(a.run.projectId, a.run.prNumber)) {
      if (finished || started.runId === a.run.id) continue;
      const from = runs.find((r) => r.id === started.runId)?.headSha;
      if (outcome === "pushed" && from === a.run.headSha) continue;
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
}

/** The checks that hadn't passed (or been skipped) on this run, by each check's latest result. */
export function notPassedOn(db: VerificationRecordDb, runId: string): MergeCheck["name"][] {
  const done = latestPerCheck(db.checks({ runId }))
    .filter((c) => c.state === "pass" || c.state === "skipped")
    .map((c) => c.check);
  return MergeCheckName.options.filter((name) => !done.includes(name));
}

/**
 * A failed run: a fix round when the mode is on and rounds are left, carrying every failure
 * known now and the reviewer's findings; a person when a failure isn't the author's to fix
 * (no round used), the rounds ran out, or no fixer can work on the branch; otherwise (a
 * request) just `failed`. `failedCi` are the CI checks that failed, so a round names the same
 * cause the check was recorded with.
 */
export async function failedAndFixed(
  end: RunEnd,
  a: ActiveRun,
  checks: readonly MergeCheck[],
  failedCi: readonly string[],
) {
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
  const limit = end.ports.tuning(run.projectId).maxFixAttempts;
  if (used >= limit) {
    return end.finish(
      a,
      "needs_person",
      `${used} of ${limit} fix rounds used; still failing: ${summary}`,
      checks,
    );
  }
  const sessions = end.ports.sessions;
  const owner = a.owner;
  const headBranch = a.pr?.headBranch ?? "";
  const ownerWorks = !!owner && sessions.usable(owner.id);
  if (
    !ownerWorks &&
    owner &&
    !owner.archivedAt &&
    owner.worktreePath &&
    owner.branch === headBranch
  ) {
    // Git checks a branch out in one worktree only, and the owner's checkout is never written
    // by another session: no round is used, a person decides.
    return end.finish(
      a,
      "needs_person",
      `The session that opened #${run.prNumber} can't take work now and still holds ${headBranch}'s checkout, so no fixer can work on it; still failing: ${summary}`,
      checks,
    );
  }
  const round = used + 1;
  const ctx = { review: a.verdict, failedCi, ciCauseNames: a.settings.ciCauseNames };
  const named = failures.map((c) => ({ c, cause: causeOf(c, ctx) }));
  const message = fixMessage(
    { number: run.prNumber, headBranch },
    round,
    limit,
    named.map(({ c, cause }) => ({ check: c.name, cause, detail: c.detail ?? "" })),
    a.findings.map((f) => ({ cause: f.cause, path: f.path, text: f.text })),
  );
  const recorded = named.map(({ c, cause }) => ({
    check: c.name as VerificationCheckName,
    cause,
  }));
  if (owner && ownerWorks) {
    // Recorded before the message goes: a restart in between can't send it twice uncounted.
    end.recorder.fixStarted(run, round, recorded, {
      kind: "owning_session",
      sessionId: owner.id,
      provider: owner.provider,
    });
    await sessions.message(owner.id, message);
  } else {
    // The fixer's work key is the run's: a second start for this round is refused, never doubled.
    const id = await sessions.start({
      projectId: run.projectId,
      kind: "fix",
      runId: run.id,
      prNumber: run.prNumber,
      headBranch,
      baseRef: `origin/${headBranch}`,
      provider: owner?.provider ?? "auto",
      model: null,
      title: `Fix #${run.prNumber}`.slice(0, 200),
      brief: message,
      sandbox: null,
    });
    end.recorder.fixStarted(run, round, recorded, { kind: "fixer_session", sessionId: id });
  }
  return end.finish(a, "failed", `fix round ${round} of ${limit}: ${summary}`, checks);
}
