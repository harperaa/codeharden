import { errorMessage } from "../../services/errors";
import type { ActiveRun } from "./active-run";
import { isConflictCheck } from "./ci-conflict";
import { type ClosedPrCtx, verifyInboxId } from "./closed-pr";
import type { RunCheck } from "./outcome";
import type { VerificationPorts } from "./ports";
import { latestPerCheck, type PrRun, type VerificationRecordDb } from "./record-db";

/**
 * Who hears of a pull request whose CI can't run because it conflicts (`ci-conflict.ts`), and
 * the person's items that are about an older head. The session that opened it is told, else the
 * project manager; a person only when neither got it moving. Nothing here verifies a head: its
 * run stays `failed`, and a new head is unverified until its own run passes.
 */

/** How long a conflict somebody was told of may stand still before a person is asked. */
export const CONFLICT_STANDS_MS = 2 * 60 * 60_000;

type Ctx = Pick<ClosedPrCtx, "ports" | "db">;

/** The conflict, when it is the only thing that failed. */
function onlyConflict(checks: readonly RunCheck[]): RunCheck | null {
  const failures = checks.filter((c) => c.state === "fail");
  const [ci] = failures;
  return failures.length === 1 && ci?.name === "ci" && isConflictCheck(ci) ? ci : null;
}

function conflicted(db: VerificationRecordDb, run: PrRun): boolean {
  return latestPerCheck(db.checks({ runId: run.id })).some(
    (c) => c.check === "ci" && c.state === "fail" && c.cause === "conflict",
  );
}

/**
 * A run without fix rounds (a request, or the mode off) found the conflict: the session that
 * opened the pull request is told, once per head. The PM that asked gets its report as always.
 */
export async function tellOwnerOfConflict(
  ports: VerificationPorts,
  db: VerificationRecordDb,
  a: ActiveRun,
  checks: readonly RunCheck[],
): Promise<void> {
  const ci = checks.find((c) => c.name === "ci" && c.state === "fail" && isConflictCheck(c));
  const { projectId, prNumber, headSha, id } = a.run;
  if (!ci || !a.owner || !ports.sessions.usable(a.owner.id)) return;
  const told = db
    .runs({ projectId, prNumber })
    .some((r) => r.id !== id && r.headSha === headSha && conflicted(db, r));
  if (told) return;
  await ports.sessions
    .message(
      a.owner.id,
      `Your pull request #${prNumber} can't be verified yet. ${ci.detail} Run the tests before you push, and don't rebase or force-push.`,
    )
    .catch((error: unknown) =>
      ports.log(`verification: #${prNumber}: conflict not told: ${errorMessage(error)}`),
    );
}

/**
 * No session can work on the branch and the conflict is all that failed: the PM is told instead
 * of a person. False when it is about more than the conflict, or there is no PM to tell.
 */
export async function tellPmOfConflict(
  ports: VerificationPorts,
  a: ActiveRun,
  checks: readonly RunCheck[],
  why: string,
): Promise<boolean> {
  const ci = onlyConflict(checks);
  if (!ci) return false;
  const { projectId, prNumber } = a.run;
  return ports
    .tellPm(projectId, `Verification of #${prNumber}: ${ci.detail} ${why}`)
    .catch((error: unknown) => {
      ports.log(`verification: tell the PM: ${errorMessage(error)}`);
      return false;
    });
}

/** The item for a conflict nobody got moving, one per head. */
export function conflictInboxId(projectId: string, prNumber: number, headSha: string): string {
  return `${verifyInboxId(projectId, prNumber)}:conflict:${headSha}`;
}

/**
 * One look at the project's open pull requests: a person's item about an older head is resolved,
 * and a conflict that stood still since its run ended goes to a person, once per head.
 */
export async function followUpOpenPrs(c: Ctx, projectId: string): Promise<void> {
  const { ports, db } = c;
  for (const pr of ports.github.openPrs(projectId)) {
    try {
      const runs = db.runs({ projectId, prNumber: pr.number });
      await resolveOldHead(c, projectId, pr.number, pr.headSha, runs);
      await conflictStands(c, projectId, pr.number, pr.headSha, runs.at(-1));
    } catch (error) {
      ports.log(`verification: #${pr.number}: follow up: ${errorMessage(error)}`);
    }
  }
}

async function resolveOldHead(
  { ports }: Ctx,
  projectId: string,
  number: number,
  headSha: string | null,
  runs: readonly PrRun[],
): Promise<void> {
  // The run each item is about: the newest that asked a person (one that couldn't verify its head
  // asks when no PM could be told), and every conflict's own head.
  const asked = runs.findLast((r) => r.state === "needs_person" || r.state === "not_verified");
  const items = [
    ...(asked ? [{ id: verifyInboxId(projectId, number), head: asked.headSha }] : []),
    ...[...new Set(runs.map((r) => r.headSha))].map((head) => ({
      id: conflictInboxId(projectId, number, head),
      head,
    })),
  ].filter((i) => i.head !== headSha && ports.inboxOpen?.(i.id));
  if (items.length === 0) return;
  // The synced list may be older than the run: GitHub says which head it is on now.
  const read = await ports.github.read(projectId, number);
  if (read.state !== "open" || !read.headSha) return;
  for (const i of items) {
    if (i.head !== read.headSha) ports.closeInbox(i.id, "A new head was pushed");
  }
}

async function conflictStands(
  { ports, db }: Ctx,
  projectId: string,
  number: number,
  headSha: string | null,
  last: PrRun | undefined,
): Promise<void> {
  if (last?.state !== "failed" || last.headSha !== headSha || !last.finishedAt) return;
  if (ports.now().getTime() - Date.parse(last.finishedAt) < CONFLICT_STANDS_MS) return;
  const id = conflictInboxId(projectId, number, last.headSha);
  // Asked once: an item a person resolved or dismissed isn't raised again for this head.
  if (!ports.inboxRaised || ports.inboxRaised(id) || !conflicted(db, last)) return;
  const owner = last.prSession.sessionId;
  if (owner && ports.sessions.usable(owner) && !ports.sessions.idle(owner)) return;
  const m = await ports.github.mergeability(projectId, number);
  if (m.state !== "open" || m.headSha !== last.headSha || m.mergeable !== "conflicting") return;
  ports.inbox({
    id,
    projectId,
    prNumber: number,
    title: `#${number} conflicts with ${m.baseBranch} and needs you`,
    body: `Conflicts with \`${m.baseBranch}\`, so CI can't run and it can't be verified. Its session or the project manager was told, and nothing was pushed since. Merge \`origin/${m.baseBranch}\` into \`${m.headBranch}\`, resolve the conflicts and push, or close the pull request.`,
  });
}
