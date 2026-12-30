import {
  type MergeCheck,
  MergeCheckName,
  type VerificationCheckName,
  type VerificationFinding,
  type VerificationFixRound,
  type VerificationRunFinished,
} from "@codeden/contracts";
import { errorMessage } from "../../services/errors";
import { notAuthorFixable } from "../../services/factory/checks";
import type { ActiveRun } from "./active-run";
import { leavesPending, SWITCHED_OFF_TEXT, settleClosedPr, verifyInboxId } from "./closed-pr";
import { tellOwnerOfConflict, tellPmOfConflict } from "./conflict-follow-up";
import { causeOf, type RunCheck, wasUnavailable } from "./outcome";
import {
  awaitingReport,
  carriedByRounds,
  changeFinding,
  claimReport,
  endReport,
} from "./outside-review";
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
    readonly db: VerificationRecordDb,
    readonly status: StatusOutbox,
    /** The run is no longer active, and how it ended. */
    private readonly remove: (a: ActiveRun, state: VerificationRunFinished["state"]) => void,
    /** The project is in verification mode now (on, and a factory). */
    readonly modeActive: (projectId: string) => boolean,
    /**
     * A merge seen by an active run: the `merged_unverified` decision made from the record and
     * the head that actually merged (`facts.ts`'s `mergedAfterEnd`), never this run's own head.
     */
    private readonly merged: (projectId: string, number: number) => Promise<void> = async () =>
      undefined,
    /** A person switched the mode on (it isn't on only because nobody chose). */
    private readonly chosen: (projectId: string) => boolean = () => true,
  ) {}

  async finish(
    a: ActiveRun,
    state: VerificationRunFinished["state"],
    why: string | null,
    checks: readonly RunCheck[],
  ): Promise<void> {
    // Once: a second end (a step and an event at the same moment) does nothing.
    if (a.ended) return;
    const finished = this.recorder.finishRun(a.run, state, { outsideUnread: a.outsideUnread });
    a.ended = true;
    // A local test job still running isn't wanted any more: its processes end with the run.
    a.local.abort?.abort();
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
    const { projectId, prNumber } = a.run;
    const byMode = a.run.requestedBy.kind === "mode";
    // Switched off while the mode's own run went on: it leaves nothing pending and asks nobody.
    const off = byMode && !this.modeActive(projectId) && leavesPending({ ...a.run, state });
    if (off) await this.status.post(a.run, "error", SWITCHED_OFF_TEXT);
    else {
      const status = statusFor(a, state);
      if (status) await this.status.post(a.run, status, statusText(state, why ?? undefined));
    }
    const judged = state === "passed" || state === "failed" || state === "needs_person";
    if (judged || state === "not_verified") this.closeEarlierFix(a, checks, "pushed");
    // An earlier head needed a person; this one passed, so nothing is asked any more.
    if (state === "passed") {
      this.ports.closeInbox(verifyInboxId(projectId, prNumber), "A later head was verified");
    }
    // A handed-over review that started again by itself has its answer: nobody has to review.
    if (state === "failed" && a.run.trigger === "retry") {
      this.ports.closeInbox(verifyInboxId(projectId, prNumber), "Verification ran again");
    }
    // What an earlier head asked about isn't this head's question.
    if (state === "not_verified" || off) {
      this.ports.closeInbox(
        verifyInboxId(projectId, prNumber),
        off ? "Verification was switched off" : "A later run couldn't verify it",
      );
    }
    if (state === "needs_person" && !off) {
      this.ports.inbox({
        id: verifyInboxId(projectId, prNumber),
        projectId,
        prNumber,
        title: `Verification of #${prNumber} needs you`,
        body: why ?? "A check needs a person.",
      });
    }
    // Where a person switched the mode on, a missing reviewer or CI is the PM's to sort out first;
    // where it is on by default, the page and the commit status say it and nobody is asked.
    const pmFirst = state === "not_verified" && byMode && !off && this.chosen(projectId);
    // Each requester gets its one report (a request that joined a mode run included); without
    // one, the mode tells the PM only when a person is needed.
    // This run's findings listed for a person that no report reached yet, claimed before the
    // report goes out so the late pass (which may run meanwhile) doesn't tell of them too.
    const now = () => this.ports.now();
    const onHead = (f: VerificationFinding) =>
      f.source === "outside_review" && f.headSha === a.run.headSha;
    // Needing a person, no round carries this head's open outside findings any more: listed, so
    // the person's report names them. Failed without a round of its own (a request, or the mode
    // off), the same, except what a dispatched round already carried (the round records say).
    const noRound =
      state === "failed" &&
      !this.fixes(projectId, prNumber).some(
        (f) => f.started.runId === a.run.id && f.finished?.outcome !== "not_sent",
      );
    const carried = carriedByRounds(this.db, projectId, prNumber);
    if (state === "needs_person" || state === "not_verified" || noRound) {
      for (const f of this.db.findings({ projectId, prNumber })) {
        if (!onHead(f) || f.state !== "open" || (noRound && carried.has(f.id))) continue;
        // A refused write never stops the report: the finding stays open, and the late pass
        // lists what no round carried on the ended run's head (`alert-run.ts`).
        try {
          changeFinding(this.db, now, f, { state: "listed_for_person" }, (x) => x.state === "open");
        } catch (error) {
          this.ports.log(`verification: #${prNumber}: list a finding: ${errorMessage(error)}`);
        }
      }
    }
    // Named in the report: this head's findings listed for a person, and the live alerts from an
    // older head the security check judged (the same set), except what a dispatched round carried.
    const reported = (f: VerificationFinding) =>
      onHead(f) || (f.url !== null && a.liveAlerts.has(f.url) && !carried.has(f.id));
    const claim = claimReport(
      this.db,
      now,
      state === "superseded"
        ? []
        : this.db
            .findings({ projectId, prNumber })
            .filter(
              (f) =>
                f.source === "outside_review" &&
                reported(f) &&
                f.state === "listed_for_person" &&
                awaitingReport(f),
            ),
    );
    const listed = claim.findings;
    // Outside tools' findings listed for a person are always reported: without a requester, the
    // project's PM gets the run's report for them.
    const to: Array<string | null> =
      a.requesters.length > 0
        ? state === "superseded"
          ? []
          : a.requesters
        : (state === "needs_person" && !off) || pmFirst || listed.length > 0
          ? [null]
          : [];
    let told = false;
    for (const sessionId of to) {
      await this.ports
        .tellPm(projectId, pmReport(finished, checks, why, listed), sessionId ?? undefined)
        .then((delivered) => {
          // No PM session to tell: nothing went out, so it doesn't count as told.
          if (delivered) told = true;
        })
        .catch((error: unknown) =>
          this.ports.log(`verification: tell the PM: ${errorMessage(error)}`),
        );
    }
    // No report went out: the late pass tells of them once it can.
    endReport(this.db, now, claim, told);
    // No PM to sort it out: the person who switched verification on hears of it.
    if (pmFirst && !told) {
      this.ports.inbox({
        id: verifyInboxId(projectId, prNumber),
        projectId,
        prNumber,
        title: `#${prNumber} couldn't be verified`,
        body: why ?? "Nothing could judge it.",
      });
    }
  }

  /**
   * Closed or merged during the run: `abandoned`. A merge is then judged like any merge after a
   * run ended: on the head that merged (which may be newer than this run's), once per head, and
   * not at all when a run passed on it.
   */
  async closed(a: ActiveRun, merged: boolean): Promise<void> {
    if (a.ended) return;
    this.closeEarlierFix(a, [], "stopped");
    await this.finish(a, "abandoned", merged ? "merged before it was verified" : "closed", []);
    // Its status (left pending) gets a final state, and an item an earlier run raised is resolved.
    await settleClosedPr(
      { ports: this.ports, db: this.db, status: this.status },
      a.run.projectId,
      a.run.prNumber,
      merged,
    );
    if (merged) await this.merged(a.run.projectId, a.run.prNumber);
  }

  /**
   * Fix rounds this pull request used so far, across its heads, from the record. A round whose
   * dispatch was refused (`not_sent`) was released and isn't counted.
   */
  roundsUsed(projectId: string, prNumber: number): number {
    return this.fixes(projectId, prNumber).filter(
      (f) => f.started.kind === "fix" && f.finished?.outcome !== "not_sent",
    ).length;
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
    checks: readonly RunCheck[],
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
        turnedGreen: started.failures.map((f) => f.check).filter((c) => passed.has(c)),
        costUsd: started.fixer.sessionId
          ? this.ports.sessions.cost([started.fixer.sessionId])
          : null,
      });
    }
  }
}

/** The commit status a run ends with; null leaves the head's as it is. */
function statusFor(a: ActiveRun, state: VerificationRunFinished["state"]) {
  switch (state) {
    case "passed":
      return "success";
    case "failed":
      return "failure";
    // An alert run's head was verified, then a high alert failed it: when it ends needing a
    // person, the head reads as failed (not pending), and the person is still asked.
    case "needs_person":
      return a.run.trigger === "alert" ? "failure" : "pending";
    case "not_verified":
      return "error";
    default:
      return null;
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
  checks: readonly RunCheck[],
  failedCi: readonly string[],
  /** Confirmed outside tools' open findings on this head: carried by location, never by text. */
  outside: readonly VerificationFinding[] = [],
) {
  const { run } = a;
  // A run superseded (or let go by a new record) while its step waited dispatches nothing.
  if (a.ended) return;
  const failed = checks.filter((c) => c.state === "fail");
  // What was missing (no CI, no reviewer) is nobody's to fix; with nothing else, it decides.
  const found = failed.filter((c) => !wasUnavailable(c, a, failedCi));
  if (failed.length > 0 && found.length === 0) {
    const why = failed.map((c) => `${c.name}: ${c.detail ?? ""}`).join("; ");
    return end.finish(a, "not_verified", why, checks);
  }
  const failures = found;
  const summary = failures.map((c) => c.name).join(", ");
  // A request's run, one started again by itself included, never gets a fix round.
  if (run.requestedBy.kind === "pm" || !end.modeActive(run.projectId)) {
    // A conflict keeps CI from running: the session that opened it hears of it all the same.
    await tellOwnerOfConflict(end.ports, end.db, a, checks);
    return end.finish(a, "failed", `failed: ${summary}`, checks);
  }
  const unfixable = failures.filter(
    (c) => c.escalate || (c.name !== "local_tests" && notAuthorFixable(c as MergeCheck)),
  );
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
    // by another session: no round is used, a person decides (the PM, when it only conflicts).
    const why = `The session that opened #${run.prNumber} can't take work now and still holds ${headBranch}'s checkout, so no fixer can work on it`;
    const told = await tellPmOfConflict(end.ports, a, checks, `${why}.`);
    return end.finish(
      a,
      told ? "failed" : "needs_person",
      `${why}; still failing: ${summary}`,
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
    outside,
  );
  const carried = outside.map((f) => f.id);
  const recorded = named.map(({ c, cause }) => ({
    check: c.name as VerificationCheckName,
    cause,
  }));
  if (owner && ownerWorks) {
    // Reserved before the message goes, so a restart in between can't send it twice uncounted;
    // a message that is refused releases the round (`not_sent`) and the next step tries again.
    const reserved = end.recorder.fixStarted(
      run,
      round,
      recorded,
      { kind: "owning_session", sessionId: owner.id, provider: owner.provider },
      carried,
    );
    try {
      await sessions.message(owner.id, message);
    } catch (error) {
      end.recorder.fixFinished(run.projectId, reserved, {
        outcome: "not_sent",
        newHead: null,
        turnedGreen: [],
        costUsd: null,
      });
      end.ports.log(`verification: #${run.prNumber}: fix round not sent: ${errorMessage(error)}`);
      return;
    }
  } else {
    // The fixer's work key is the run's: a second start for this round is refused, never doubled.
    // A start that fails records nothing, so no round is used; the step tries again.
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
    if (a.ended) {
      // Let go while the fixer started: it isn't wanted, and no round is used.
      await sessions.stop(id).catch(() => undefined);
      return;
    }
    end.recorder.fixStarted(
      run,
      round,
      recorded,
      { kind: "fixer_session", sessionId: id },
      carried,
    );
  }
  return end.finish(a, "failed", `fix round ${round} of ${limit}: ${summary}`, checks);
}
