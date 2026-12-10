import type { Project } from "@codeden/contracts";
import { errorMessage } from "../../services/errors";
import type { ActiveRun } from "./active-run";
import type { Admission } from "./admission";
import { ownershipOf } from "./facts";
import { isHighAlert, type OutsideReview } from "./outside-review";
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
 * `pending`, and `security` fails on it. Phase 4 will reuse every other result; until then the
 * run is full, the review included.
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
}

export async function afterRunPass(
  c: AfterRunContext,
  project: Project,
  number: number,
  tools: readonly string[],
): Promise<void> {
  if (tools.length === 0) return;
  const last = c.db.runs({ projectId: project.id, prNumber: number }).at(-1);
  // A run still going reads the tools itself on each step.
  if (!last || last.state === "running" || c.active.has(last.id)) return;
  const { newHigh, listed } = await c.outside.sync(last, tools, true, c.live);
  if (!c.live()) return;
  // High alerts the ended run's head still owes a run, from the record.
  const pending = c.db
    .findings({ projectId: project.id, prNumber: number })
    .filter(
      (f) =>
        f.source === "outside_review" &&
        f.runId === last.id &&
        f.state === "open" &&
        isHighAlert(f),
    );
  const decision = pending.length > 0 ? await alertRun(c, project, number, last) : "none";
  if (!c.live()) return;
  // On an older head (no run of its own to supersede): listed at once, as any late finding.
  const older = newHigh.filter((f) => f.runId !== last.id);
  const unrun = c.outside.list([...older, ...(decision === "no_run" ? pending : [])]);
  const toTell = [...listed, ...unrun];
  // The run's report was already sent: findings listed now get a report of their own, to the
  // PM that asked for the run, else the project's PM.
  if (toTell.length > 0) {
    const to = last.requestedBy.kind === "pm" ? last.requestedBy.sessionId : undefined;
    await c.ports
      .tellPm(project.id, lateFindingsReport(last, toTell), to)
      .catch((error: unknown) =>
        c.ports.log(`verification: tell the PM of late findings: ${errorMessage(error)}`),
      );
  }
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
): Promise<"started" | "no_run" | "retry"> {
  // An outside pull request is only ever reviewed read-only, in a sandbox, on request: an alert
  // never starts an ordinary run on it.
  if (last.state !== "passed" || last.outside) return "no_run";
  try {
    const read = await c.ports.github.read(project.id, number);
    if (read.state !== "open" || read.headSha !== last.headSha) return "no_run";
    const own = await ownershipOf(c.ports, project, read);
    if (!own.owned) return "no_run";
    if (!c.live()) return "retry";
    const admitted = await c.admission.admit(project, read, {
      trigger: "alert",
      requestedBy: { kind: "mode" },
      previousRunId: last.id,
      outside: false,
      owner: own.session,
    });
    return admitted.kind === "not_started" ? "retry" : "started";
  } catch (error) {
    c.ports.log(`verification: #${number}: start an alert run: ${errorMessage(error)}`);
    return "retry";
  }
}
