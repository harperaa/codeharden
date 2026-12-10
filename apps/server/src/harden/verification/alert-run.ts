import type { Project } from "@codeden/contracts";
import type { ActiveRun } from "./active-run";
import type { Admission } from "./admission";
import { ownershipOf } from "./facts";
import type { OutsideReview } from "./outside-review";
import type { VerificationPorts } from "./ports";
import type { VerificationRecordDb } from "./record-db";

/**
 * Outside review tools after a pull request's latest run ended
 * (`docs/codeharden-verification-design.md` §3.1, "Fix rounds"): what they say now is recorded
 * and listed for a person, and never starts a round or moves a verified head, with one exception:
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
  const { newHigh } = await c.outside.sync(last, tools, true);
  if (last.state !== "passed" || !newHigh.some((f) => f.headSha === last.headSha)) return;
  const read = await c.ports.github.read(project.id, number);
  if (read.state !== "open" || read.headSha !== last.headSha) return;
  const own = await ownershipOf(c.ports, project, read);
  await c.admission.admit(project, read, {
    trigger: "alert",
    requestedBy: { kind: "mode" },
    previousRunId: last.id,
    outside: false,
    owner: own.session,
  });
}
