import type { Project, VerificationFinding } from "@codeden/contracts";
import { errorMessage } from "../../services/errors";
import type { ActiveRun } from "./active-run";
import type { Admission } from "./admission";
import { ownershipOf } from "./facts";
import type { OutsideReview } from "./outside-review";
import type { VerificationPorts } from "./ports";
import { lateFindingsReport } from "./prompts";
import type { PrRun, VerificationRecordDb } from "./record-db";

/**
 * Outside review tools after a pull request's latest run ended
 * (`docs/codeharden-verification-design.md` §3.1, "Fix rounds"): what they say now is recorded
 * and listed for a person (the PM gets a report naming them), and never starts a round or moves a
 * verified head, with one exception:
 * a high or critical code scanning alert on a head whose run `passed` starts a new full run on
 * that head (`trigger: alert`). Its `run.started` supersedes the passed run, the status goes
 * `pending`, and `security` fails on it. Phase 4 will reuse every other result; until then the
 * run is full, the review included.
 */
export async function afterRunPass(
  c: {
    ports: VerificationPorts;
    db: VerificationRecordDb;
    outside: OutsideReview;
    admission: Admission;
    active: ReadonlyMap<string, ActiveRun>;
  },
  project: Project,
  number: number,
  tools: readonly string[],
): Promise<void> {
  if (tools.length === 0) return;
  const last = c.db.runs({ projectId: project.id, prNumber: number }).at(-1);
  // A run still going reads the tools itself on each step.
  if (!last || last.state === "running" || c.active.has(last.id)) return;
  const { newHigh, listed } = await c.outside.sync(last, tools, true);
  // A high alert on the passed run's head starts the alert run, which carries it. Every other
  // one (the run ended failed or needing a person, an older head, or no run could start) is
  // listed for a person with the rest.
  const carried = await alertRun(c, project, number, last, newHigh).catch((error: unknown) => {
    c.ports.log(`verification: start an alert run: ${errorMessage(error)}`);
    return false;
  });
  const unrun = c.outside.list(newHigh.filter((f) => !(carried && f.headSha === last.headSha)));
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

/** Starts the alert run when `last` passed and a new high alert is on its head; true if one did. */
async function alertRun(
  c: Parameters<typeof afterRunPass>[0],
  project: Project,
  number: number,
  last: PrRun,
  newHigh: readonly VerificationFinding[],
): Promise<boolean> {
  if (last.state !== "passed" || !newHigh.some((f) => f.headSha === last.headSha)) return false;
  const read = await c.ports.github.read(project.id, number);
  if (read.state !== "open" || read.headSha !== last.headSha) return false;
  const own = await ownershipOf(c.ports, project, read);
  const admitted = await c.admission.admit(project, read, {
    trigger: "alert",
    requestedBy: { kind: "mode" },
    previousRunId: last.id,
    outside: false,
    owner: own.session,
  });
  return admitted.kind !== "not_started";
}
