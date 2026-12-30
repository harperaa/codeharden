import { randomUUID } from "node:crypto";
import type {
  AllowLargePullRequestInput,
  FactoryTuning,
  MergeCheck,
  Project,
  VerificationChangeSize,
  VerificationSizeAllowance,
  VerificationSizeAllowedBy,
} from "@codeden/contracts";
import { conflict, errorMessage, notFound } from "../../services/errors";
import type { FactoryPr } from "../../services/factory/github-port";
import { changeSize, overSizeLimit, sizeLimitText } from "../../services/factory/size";
import { workStarter } from "../../services/sessions/origin";
import type { ActiveRun } from "./active-run";
import { verifyInboxId } from "./closed-pr";
import type { VerificationPorts } from "./ports";
import { latestPerCheck, type PrRun, type VerificationRecordDb } from "./record-db";
import { workingChange } from "./working-change";

/**
 * A pull request over the size limit, outside the factory: a project manager, the orchestrator
 * (`allow_large_pull_request`) or the owner (the Verification page) may allow it with a reason,
 * by its number or, after a preflight's size failure, by the session that will open it. It covers
 * size only, up to the size at the time plus 20%; CI, the review, tests and protected areas still
 * count. Without one, the project's manager is asked; a person only when there is none to ask.
 */

interface Ctx {
  ports: VerificationPorts;
  db: VerificationRecordDb;
}

/** Room for fixes: 20% over the measured size, rounded up. */
const withRoom = (n: number) => Math.ceil((n * 6) / 5);

const count = (n: number, what: string) => `${n.toLocaleString("en")} ${what}${n === 1 ? "" : "s"}`;
const sizeText = (s: VerificationChangeSize) =>
  `${count(s.lines, "line")} in ${count(s.files, "file")}`;

const WHO = { pm: "the PM", orchestrator: "the orchestrator", person: "the owner" } as const;

/** The project's allowances, oldest first. */
export const sizeAllowances = (
  db: VerificationRecordDb,
  projectId: string,
): VerificationSizeAllowance[] =>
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
  const all = sizeAllowances(db, of.projectId);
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

/**
 * The factory's checks with a size failure the allowance covers turned into a pass that says who
 * allowed it, up to which size and why; past its ceiling the failure stays and says so. Every
 * other check is returned as it is.
 */
export function withSizeAllowance(
  checks: readonly MergeCheck[],
  pr: FactoryPr,
  tuning: Pick<FactoryTuning, "maxChangedLines" | "maxChangedFiles">,
  allowed: VerificationSizeAllowance | null,
): MergeCheck[] {
  if (!allowed) return [...checks];
  const { ceiling } = allowed;
  // Each limit that is set, raised to the ceiling where that is higher.
  const covered = !overSizeLimit(changeSize(pr), {
    maxChangedLines:
      tuning.maxChangedLines === null ? null : Math.max(tuning.maxChangedLines, ceiling.lines),
    maxChangedFiles:
      tuning.maxChangedFiles === null ? null : Math.max(tuning.maxChangedFiles, ceiling.files),
  });
  const who = WHO[allowed.allowedBy.kind];
  return checks.map((c) => {
    if (c.name !== "size" || c.state !== "fail") return c;
    return covered
      ? {
          ...c,
          state: "pass",
          detail: `${c.detail}; allowed by ${who} up to ${sizeText(ceiling)}: ${allowed.reason}`,
        }
      : { ...c, detail: `${c.detail}, and past the ${sizeText(ceiling)} ${who} allowed` };
  });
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
 * The size is all that stopped the run: the manager is asked, not a person (the one that started
 * the work when one did, else the project's). False when a person has to be asked: more than the
 * size stopped it, there is no manager to tell, or the pull request is the manager's own.
 */
export async function tellManagerOfSize(
  ports: VerificationPorts,
  a: ActiveRun,
  stops: readonly MergeCheck[],
): Promise<boolean> {
  const [size] = stops;
  if (stops.length !== 1 || size?.name !== "size" || a.owner?.role === "pm") return false;
  const starter = a.owner ? workStarter(a.owner) : null;
  const { projectId, prNumber } = a.run;
  const split = a.owner ? `Have its session (${a.owner.id}) split it` : "Have it split";
  const told = await ports
    .tellPm(
      projectId,
      `Verification of #${prNumber} stopped before its review: ${size.detail}. ${split}, or, when it can't be split (an initial scaffold, a stack migration), call \`allow_large_pull_request\` with number ${prNumber} and the reason: verification then starts again by itself. It covers size only, up to 20% more than now.`,
      starter?.kind === "pm" ? starter.id : undefined,
    )
    .catch((error: unknown) => {
      ports.log(`verification: tell the PM: ${errorMessage(error)}`);
      return false;
    });
  // An earlier head's question to the person: the manager has it now.
  if (told) ports.closeInbox(verifyInboxId(projectId, prNumber), "The project manager was asked");
  return told;
}

/** The run ended before its review because of its size, and nothing else stopped it. */
function stoppedOnSize(db: VerificationRecordDb, run: PrRun): boolean {
  if (run.origin !== "verification") return false;
  if (run.state !== "needs_person" && run.state !== "failed") return false;
  const failed = latestPerCheck(db.checks({ runId: run.id })).filter((c) => c.state === "fail");
  return failed.length === 1 && failed[0]?.check === "size";
}

/**
 * The run to start again on this head: its latest stopped on its size, and an allowance was given
 * for the pull request after that run started. So each allowance starts it at most once, and one
 * the change has outgrown doesn't start it over and over.
 */
export function allowedSizeDue(
  db: VerificationRecordDb,
  projectId: string,
  number: number,
  headSha: string | null,
): PrRun | null {
  const last = db.runs({ projectId, prNumber: number }).at(-1);
  if (!last || last.headSha !== headSha || !stoppedOnSize(db, last)) return null;
  const rows = db.records({ projectId, kinds: ["run.started", "size.allowed"] });
  const started = rows.findIndex((r) => r.kind === "run.started" && r.payload.id === last.id);
  const given = rows.findLastIndex(
    (r) =>
      r.kind === "size.allowed" && r.payload.prNumber === number && r.payload.carriedFrom === null,
  );
  return given > started ? last : null;
}

/** The size of what a session would push now, through its own runner. */
async function sessionSize(ports: VerificationPorts, projectId: string, sessionId: string) {
  const session = ports.sessions.get(sessionId);
  if (session?.projectId !== projectId) {
    throw notFound(`No session ${sessionId} in this project`, "session_not_found");
  }
  const base = session.baseBranch ?? ports.github.repo(projectId).defaultBranch;
  try {
    const { files } = await ports.sessions.diffToWorkingTree(session, `origin/${base}`);
    return changeSize(workingChange(session, { title: "", body: "" }, files));
  } catch (error) {
    throw conflict(
      `The size of session ${sessionId}'s change couldn't be read, so nothing was recorded (${errorMessage(error)}). Try again, or allow the pull request by its number once it is open.`,
      "size_unknown",
    );
  }
}

/**
 * Record an allowance (the tool, or the owner's route); the service's next pass acts on it. The
 * size is measured here, never taken from the caller: it sets the ceiling.
 */
export async function allowLarge(
  { ports, db }: Ctx,
  project: Project,
  input: Omit<AllowLargePullRequestInput, "projectId">,
  by: VerificationSizeAllowedBy,
  /** False once a new record was started: nothing is written there. */
  live: () => boolean,
): Promise<string> {
  const projectId = project.id;
  const status = db.status();
  if (status.state !== "ok") {
    throw conflict(`It can't be recorded: ${status.reason}`, "verification_record");
  }
  if (!ports.github.isGithubProject(projectId)) {
    throw conflict("This project isn't on GitHub: it has no pull requests", "not_github");
  }
  const open = ports.github.openPrs(projectId);
  let number = input.number ?? null;
  let sessionId = input.sessionId ?? null;
  // The session's pull request exists already: that one is meant.
  if (sessionId !== null) number = open.find((p) => p.sessionId === sessionId)?.number ?? null;
  if (number !== null) {
    if (ports.factoryItem(projectId, number)) {
      throw conflict(
        `#${number} is a factory item's: its project manager uses factory_allow_large_change with its item id`,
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
  if (sessionId !== null && sessionId === by.sessionId) {
    throw conflict(
      "You can't allow your own pull request: someone else decides",
      "own_pull_request",
    );
  }
  const size =
    number !== null
      ? changeSize(await ports.github.details(projectId, number))
      : await sessionSize(ports, projectId, sessionId as string);
  const measured = { lines: size.lines, files: size.files };
  const what = number !== null ? `#${number}` : `Session ${sessionId}'s change`;
  const tuning = ports.tuning(projectId);
  if (!overSizeLimit(size, tuning)) {
    throw conflict(
      `${what} is ${sizeText(measured)}, within the limit of ${sizeLimitText(tuning)}: there is nothing to allow`,
      "within_limit",
    );
  }
  if (!live()) {
    throw conflict("A new record is being started: ask again", "verification_record");
  }
  const ceiling = { lines: withRoom(measured.lines), files: withRoom(measured.files) };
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
      allowedBy: by,
      measured,
      ceiling,
      carriedFrom: null,
      at,
    },
  });
  const upTo = `up to ${sizeText(ceiling)} (it is ${sizeText(measured)} now)`;
  const rest = "CI, the review, tests and protected areas still count.";
  if (number === null) {
    return `Recorded: the next pull request session ${sessionId} opens may be over the size limit, ${upTo}. Tell it to call create_pull_request again. ${rest}`;
  }
  const last = db.runs({ projectId, prNumber: number }).at(-1);
  if (!last || !stoppedOnSize(db, last)) {
    return `Recorded: #${number} may be over the size limit, ${upTo}. ${rest}`;
  }
  ports.closeInbox(verifyInboxId(projectId, number), "Its size was allowed");
  return `Recorded: #${number} may be over the size limit, ${upTo}, and its verification starts again by itself. ${rest}`;
}
