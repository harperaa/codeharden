import type { Project, VerificationFinding } from "@codeden/contracts";
import { errorMessage } from "../../services/errors";
import type { ActiveRun } from "./active-run";
import type { Admission } from "./admission";
import { ownershipOf } from "./facts";
import { carriedByRounds, confirmedTool, type OutsideReview } from "./outside-review";
import type { VerificationPorts } from "./ports";
import { lateFindingsReport } from "./prompts";
import type { PrRun, VerificationRecordDb } from "./record-db";

/**
 * Outside review tools after a pull request's latest run ended
 * (`docs/codeharden-verification-design.md` §3.1, "Fix rounds"): what they say now is recorded
 * and listed for a person (the PM gets a report naming them), and never starts a round or moves a
 * verified head, with one exception: a high or critical code scanning alert on the head of a run
 * that `passed`, on a pull request of the project's own sessions, starts a new full run on that
 * head (`trigger: alert`). Its `run.started` supersedes the passed run, the status goes
 * `pending`, and `security` fails on it. The passed run's stored review is reused when its diff
 * key is known (phase 4, `reuse.ts`), so no reviewer runs; stage 0, CI, the audit and the alerts
 * are judged on the head again.
 *
 * What is still to do is read from the record, not from what this pass happened to see first: a
 * high alert recorded on the ended run's head stays `open` until an alert run starts (and carries
 * it) or no run can (and it is listed for a person). A pass that fails on the way (GitHub didn't
 * answer, admission was held) leaves it `open`, and the next pass tries again.
 */
export interface AfterRunContext {
  ports: VerificationPorts;
  db: VerificationRecordDb;
  outside: OutsideReview;
  admission: Admission;
  active: ReadonlyMap<string, ActiveRun>;
  /** False once the record this pass began on was replaced (a new record started). */
  live: () => boolean;
  /** The project's confirmed outside review tools now (a person may change them mid-pass). */
  tools: (projectId: string) => readonly string[];
}

export async function afterRunPass(
  c: AfterRunContext,
  project: Project,
  number: number,
  tools: readonly string[],
): Promise<void> {
  const last = c.db.runs({ projectId: project.id, prNumber: number }).at(-1);
  // A run still going reads the tools itself on each step, and its end reports what it listed.
  if (!last || last.state === "running" || c.active.has(last.id)) return;
  // Asked after every wait, before anything is recorded, listed or reported: a run started
  // meanwhile (a request on the same head) owns what it finds, and its own report names it.
  const current = () =>
    c.live() &&
    c.db.runs({ projectId: project.id, prNumber: number }).at(-1)?.id === last.id &&
    !c.active.has(last.id);
  if (tools.length > 0) {
    // A finding on an older commit, or on a run that ended, is recorded listed for a person.
    // Each source is read on its own: alerts still start their run when the threads can't be read.
    // The confirmed list is read again after GitHub answers, before anything is recorded or
    // selected: a tool a person unconfirmed meanwhile takes in nothing more.
    const { read } = await c.outside.sync(last, () => c.tools(project.id), true, current);
    if (!current()) return;
    for (const u of read.unread) {
      c.ports.log(`verification: #${number}: ${u.source} couldn't be read: ${u.error}`);
    }
    const owed = () => owedListing(c, project.id, number, last.headSha);
    const pending = owed().filter((f) => c.outside.isHighNow(f));
    const decision =
      pending.length > 0 ? await alertRun(c, project, number, last, pending) : "none";
    // The alert run started carries its head's open findings (and is the latest run now).
    if (decision === "started" || !current()) return;
    // Otherwise each is listed for a person, as the record has it now (`list` reads each again),
    // so nothing is undone: every one when no run can take them, else those not high now (a
    // comment the run's end couldn't list, an alert GitHub lowered); a high one waits for the
    // retry.
    c.outside.list(decision === "no_run" ? owed() : owed().filter((f) => !c.outside.isHighNow(f)));
  }
  await reportLate(c, project.id, number, last);
}

/**
 * The one rule after a run ended: an open finding on its head that no dispatched round still
 * owns (the round records say so, by occurrence) is either a high alert owed its alert run, or
 * the person's. By head, so one first seen under an earlier run on this head (and reopened)
 * counts; one first seen on an older head stays report-only. Only a tool still confirmed counts
 * (an unconfirmed tool's findings stay as history).
 */
export function owedListing(
  c: Pick<AfterRunContext, "db" | "tools">,
  projectId: string,
  number: number,
  headSha: string,
): VerificationFinding[] {
  const carried = carriedByRounds(c.db, projectId, number);
  const tools = c.tools(projectId);
  return c.db
    .findings({ projectId, prNumber: number })
    .filter(
      (f) =>
        f.source === "outside_review" &&
        f.headSha === headSha &&
        f.state === "open" &&
        !carried.has(f.id) &&
        confirmedTool(tools, [f.tool]) !== null,
    );
}

/**
 * Every finding listed for a person that no report reached yet, whichever run (or none) it is on,
 * except what a dispatched round carried: claimed first, so a report is sent once, and given back
 * when it couldn't be sent. The run's report was already sent: these get a report of their own,
 * to the PM that asked for the run, else the project's PM. Also asked for a pull request that
 * left the open list with a report still owed (`service.ts`'s tick), so it is sent once a PM
 * can be told.
 */
export async function reportLate(
  c: Pick<AfterRunContext, "ports" | "outside">,
  projectId: string,
  number: number,
  last: PrRun,
): Promise<void> {
  const claim = c.outside.claimReport(c.outside.unreported(projectId, number));
  if (claim.findings.length === 0) return;
  const to = last.requestedBy.kind === "pm" ? last.requestedBy.sessionId : undefined;
  let delivered = false;
  try {
    // `false`: no PM session to tell, so nothing was sent.
    delivered = await c.ports.tellPm(projectId, lateFindingsReport(last, claim.findings), to);
  } catch (error) {
    c.ports.log(`verification: tell the PM of late findings: ${errorMessage(error)}`);
  }
  // Not delivered: what this claim still holds is given back, and told on a later pass. (A new
  // record started meanwhile doesn't hold these findings, so nothing is written there.)
  c.outside.endReport(claim, delivered);
}

/**
 * Whether the alert run starts for `last`'s head. `started`: it did (or joined one), and carries
 * the alerts. `no_run`: none can (the run didn't pass, the pull request closed or moved on, or it
 * isn't the project's own), so they are listed for a person. `retry`: not now (GitHub didn't
 * answer, admission was held); they stay `open` for the next pass.
 */
async function alertRun(
  c: AfterRunContext,
  project: Project,
  number: number,
  last: PrRun,
  pending: readonly VerificationFinding[],
): Promise<"started" | "no_run" | "retry"> {
  // Asked again inside admission, from the record and the settings as they are then.
  const ids = new Set(pending.map((f) => f.id));
  const stillDue = () => {
    const tools = c.tools(project.id);
    return c.db
      .findings({ projectId: project.id, prNumber: number })
      .some(
        (f) =>
          ids.has(f.id) &&
          f.state === "open" &&
          c.outside.isHighNow(f) &&
          confirmedTool(tools, [f.tool]) !== null,
      );
  };
  // An outside pull request is only ever reviewed read-only, in a sandbox, on request: an alert
  // never starts an ordinary run on it.
  if (last.state !== "passed" || last.outside) return "no_run";
  try {
    const read = await c.ports.github.read(project.id, number);
    if (read.state !== "open" || read.headSha !== last.headSha) return "no_run";
    const own = await ownershipOf(c.ports, project, read);
    if (!own.owned) return "no_run";
    if (!c.live()) return "retry";
    // The alerts are read from GitHub again just before a passed run is superseded: one fixed,
    // dismissed or lowered meanwhile no longer calls for a run. Not read: they wait for a retry.
    // The confirmed tools are read after GitHub answers, as on the pass's own read.
    const fresh = await c.outside.sync(last, () => c.tools(project.id), true, c.live);
    if (!c.live()) return "retry";
    if (fresh.read.unread.some((u) => u.source === "code_scanning")) return "retry";
    const admitted = await c.admission.admit(project, read, {
      trigger: "alert",
      requestedBy: { kind: "mode" },
      previousRunId: last.id,
      outside: false,
      owner: own.session,
      stillDue,
    });
    if (admitted.kind !== "not_started") return "started";
    // Closed or merged meanwhile: no run will start, so the alerts go to a person.
    return admitted.closed ? "no_run" : "retry";
  } catch (error) {
    c.ports.log(`verification: #${number}: start an alert run: ${errorMessage(error)}`);
    return "retry";
  }
}
