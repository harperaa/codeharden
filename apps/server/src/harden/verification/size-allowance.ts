import { randomUUID } from "node:crypto";
import type {
  AllowLargePullRequestInput,
  MergeCheck,
  Project,
  VerificationSizeAllowance,
} from "@codeden/contracts";
import { conflict, errorMessage, notFound } from "../../services/errors";
import { changeSize, overSizeLimit } from "../../services/factory/size";
import { workStarter } from "../../services/sessions/origin";
import type { ActiveRun } from "./active-run";
import { verifyInboxId } from "./closed-pr";
import type { VerificationPorts } from "./ports";
import { latestPerCheck, type PrRun, type VerificationRecordDb } from "./record-db";

/**
 * A pull request over the size limit, outside the factory: a project manager may allow it with a
 * reason (`allow_large_pull_request`), by its number or, after a preflight's size failure, by the
 * session that will open it. The factory's rule and wording: it covers size only, so CI, the
 * review, tests and protected areas still count. Without one, the pull request of a session a
 * manager started goes to that manager; a person is asked only about sessions they started.
 */

interface Ctx {
  ports: VerificationPorts;
  db: VerificationRecordDb;
}

const allowances = (db: VerificationRecordDb, projectId: string): VerificationSizeAllowance[] =>
  db
    .records({ projectId, kinds: ["size.allowed"] })
    .flatMap((r) => (r.kind === "size.allowed" ? [r.payload] : []));

/**
 * The allowance that counts for this pull request: the newest given for its number, else the
 * newest its session got before it existed that no other pull request took. `prNumber` null: a
 * preflight, so only the session's.
 */
export function sizeAllowance(
  db: VerificationRecordDb,
  of: { projectId: string; prNumber: number | null; sessionId: string | null },
): VerificationSizeAllowance | null {
  const all = allowances(db, of.projectId);
  const byNumber =
    of.prNumber === null ? undefined : all.findLast((x) => x.prNumber === of.prNumber);
  if (byNumber) return byNumber;
  if (of.sessionId === null) return null;
  const taken = new Set(all.map((x) => x.carriedFrom));
  return (
    all.findLast((x) => x.prNumber === null && x.sessionId === of.sessionId && !taken.has(x.id)) ??
    null
  );
}

/** An oversized pull request takes its session's allowance: it covers no second one. */
export function takeAllowance(
  { ports, db }: Ctx,
  a: ActiveRun,
  allowed: VerificationSizeAllowance | null,
): void {
  if (!allowed || allowed.prNumber !== null || !a.pr) return;
  if (!overSizeLimit(changeSize(a.pr), ports.tuning(a.run.projectId))) return;
  const at = ports.now().toISOString();
  db.append({
    projectId: allowed.projectId,
    at,
    kind: "size.allowed",
    payload: {
      ...allowed,
      id: randomUUID(),
      prNumber: a.run.prNumber,
      carriedFrom: allowed.id,
      at,
    },
  });
}

/**
 * The size is all that stopped the run and a manager started the work: that manager is told, not
 * a person. False when a person has to be asked (their own session, more than the size, or no
 * project manager to tell).
 */
export async function tellManagerOfSize(
  ports: VerificationPorts,
  a: ActiveRun,
  stops: readonly MergeCheck[],
): Promise<boolean> {
  const [size] = stops;
  if (stops.length !== 1 || size?.name !== "size" || !a.owner) return false;
  const starter = workStarter(a.owner);
  if (starter.kind === "user") return false;
  const { projectId, prNumber } = a.run;
  return ports
    .tellPm(
      projectId,
      `Verification of #${prNumber} stopped before its review: ${size.detail}. Have its session (${a.owner.id}) split it, or, when it can't be split (an initial scaffold, a stack migration), call \`allow_large_pull_request\` with number ${prNumber} and the reason: verification then starts again by itself. It covers size only.`,
      starter.kind === "pm" ? starter.id : undefined,
    )
    .catch((error: unknown) => {
      ports.log(`verification: tell the PM: ${errorMessage(error)}`);
      return false;
    });
}

/** The run ended before its review because of its size, and nothing else stopped it. */
function stoppedOnSize(db: VerificationRecordDb, run: PrRun): boolean {
  if (run.origin !== "verification") return false;
  if (run.state !== "needs_person" && run.state !== "failed") return false;
  const failed = latestPerCheck(db.checks({ runId: run.id })).filter((c) => c.state === "fail");
  return failed.length === 1 && failed[0]?.check === "size";
}

/** The run to start again on this head: its latest stopped on its size, which is allowed now. */
export function allowedSizeDue(
  db: VerificationRecordDb,
  projectId: string,
  number: number,
  headSha: string | null,
): PrRun | null {
  const last = db.runs({ projectId, prNumber: number }).at(-1);
  if (!last || last.headSha !== headSha || !stoppedOnSize(db, last)) return null;
  const of = { projectId, prNumber: number, sessionId: last.prSession.sessionId };
  return sizeAllowance(db, of) ? last : null;
}

/** `allow_large_pull_request`: record the PM's allowance; the service's next pass acts on it. */
export async function allowLarge(
  { ports, db }: Ctx,
  project: Project,
  input: AllowLargePullRequestInput,
  pmSessionId: string,
): Promise<string> {
  const projectId = project.id;
  const status = db.status();
  if (status.state !== "ok") {
    throw conflict(`It can't be recorded: ${status.reason}`, "verification_record");
  }
  const open = ports.github.openPrs(projectId);
  let number = input.number ?? null;
  let sessionId = input.sessionId ?? null;
  if (sessionId !== null) {
    if (ports.sessions.get(sessionId)?.projectId !== projectId) {
      throw notFound(`No session ${sessionId} in this project`, "session_not_found");
    }
    // Its pull request exists already: that one is meant.
    number = open.find((p) => p.sessionId === sessionId)?.number ?? null;
  }
  if (number !== null) {
    if (ports.factoryItem(projectId, number)) {
      throw conflict(
        `#${number} is a factory item's: use factory_allow_large_change with its item id`,
        "factory_item",
      );
    }
    const read = await ports.github.read(projectId, number);
    if (read.state !== "open") throw conflict(`#${number} is ${read.state}`, "no_open_pr");
    sessionId ??=
      open.find((p) => p.number === number)?.sessionId ??
      ports.sessions.linked(projectId, number, read.headBranch)?.id ??
      null;
  }
  if (sessionId === pmSessionId) {
    throw conflict("You can't allow your own pull request: a person decides", "own_pull_request");
  }
  const at = ports.now().toISOString();
  db.append({
    projectId,
    at,
    kind: "size.allowed",
    payload: {
      id: randomUUID(),
      projectId,
      prNumber: number,
      sessionId,
      reason: input.reason,
      allowedBy: pmSessionId,
      carriedFrom: null,
      at,
    },
  });
  const rest = "CI, the review, tests and protected areas still count.";
  if (number === null) {
    return `Recorded: the next pull request session ${sessionId} opens may be over the size limit. Tell it to call create_pull_request again. ${rest}`;
  }
  const last = db.runs({ projectId, prNumber: number }).at(-1);
  if (!last || !stoppedOnSize(db, last)) {
    return `Recorded: #${number} may be over the size limit. ${rest}`;
  }
  ports.closeInbox(verifyInboxId(projectId, number), "The project manager allowed its size");
  return `Recorded: #${number} may be over the size limit, and its verification starts again by itself. ${rest}`;
}
