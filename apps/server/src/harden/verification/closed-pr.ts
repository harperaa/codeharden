import { errorMessage } from "../../services/errors";
import { VERIFICATION_STATUS_CONTEXT } from "./ci";
import type { VerificationPorts } from "./ports";
import type { PrRun, VerificationRecordDb } from "./record-db";
import type { StatusOutbox } from "./status-outbox";

/**
 * A pull request that was merged or closed (issue #227): its "Verification of #N needs you" item
 * is resolved, and a commit status its last run left `pending` (a person was needed, the run
 * erred, or it was let go when the pull request closed) gets a final state, `error`, which says
 * the head was never verified. A head that passed or failed keeps its status. Nothing here
 * verifies, merges or records a verdict: a merge is still judged by `mergedAfterEnd`.
 */

/** The inbox item a run that needs a person raises for its pull request. */
export function verifyInboxId(projectId: string, prNumber: number): string {
  return `inbox:harden-verify:${projectId}:${prNumber}`;
}

/** Whether a run that ended so left its head's status `pending` (an alert run's person: `failure`). */
export function leavesPending(run: Pick<PrRun, "state" | "trigger">): boolean {
  if (run.state === "needs_person") return run.trigger !== "alert";
  return run.state === "error" || run.state === "abandoned";
}

/** The status on a head whose verification was switched off before it ended with an answer. */
export const SWITCHED_OFF_TEXT = "Not verified: verification was switched off";

/** Run states after which the pull request's inbox item may still be open. */
const ASKS = new Set(["needs_person", "not_verified", "error", "abandoned"]);

export interface ClosedPrCtx {
  ports: VerificationPorts;
  db: VerificationRecordDb;
  status: StatusOutbox;
}

export function closedStatusText(merged: boolean): string {
  return merged
    ? "Not verified: merged before verification finished"
    : "Not verified: the pull request was closed";
}

/** Resolve the item and finish the last run's status. A run still going is left to itself. */
export async function settleClosedPr(
  ctx: ClosedPrCtx,
  projectId: string,
  prNumber: number,
  merged: boolean,
): Promise<void> {
  ctx.ports.closeInbox(
    verifyInboxId(projectId, prNumber),
    merged ? "The pull request was merged" : "The pull request was closed",
  );
  const last = ctx.db.runs({ projectId, prNumber }).at(-1);
  if (!last || !leavesPending(last)) return;
  await ctx.status.post(last, "error", closedStatusText(merged));
}

/**
 * Verification was switched off: the open pull requests whose last run the mode started and left
 * pending get a final status, and what those runs asked of a person is resolved. A run a PM asked
 * for keeps its answer: the switch isn't about it. `ask` reads GitHub first and writes only over a
 * status that is still pending (the pass at a start, which doesn't know what was settled before).
 * True when every read answered.
 */
export async function settleSwitchedOff(
  ctx: ClosedPrCtx,
  projectId: string,
  ask: boolean,
): Promise<boolean> {
  let whole = true;
  for (const pr of ctx.ports.github.openPrs(projectId)) {
    const last = ctx.db.runs({ projectId, prNumber: pr.number }).at(-1);
    if (last?.requestedBy.kind !== "mode" || last.origin === "factory") continue;
    if (ASKS.has(last.state)) {
      ctx.ports.closeInbox(verifyInboxId(projectId, pr.number), "Verification was switched off");
    }
    if (!leavesPending(last) || last.headSha !== pr.headSha) continue;
    try {
      if (ask) {
        const { statuses } = await ctx.ports.github.headChecks(projectId, last.headSha);
        // GitHub lists a context's newest status first.
        const own = statuses.find((s) => s.context === VERIFICATION_STATUS_CONTEXT);
        if (own?.state !== "pending") continue;
      }
      await ctx.status.post(last, "error", SWITCHED_OFF_TEXT);
    } catch (error) {
      whole = false;
      ctx.ports.log(`verification: #${pr.number}: settle its status: ${errorMessage(error)}`);
    }
  }
  return whole;
}

/**
 * Once after an upgrade (and at each start): pull requests whose item is still open while their
 * last run ended without a verdict are read from GitHub now, and the merged or closed ones are
 * settled. Bounded by the open items, so a settled pull request isn't read again. True when every
 * read answered.
 */
export async function sweepClosedPrs(ctx: ClosedPrCtx, projectId: string): Promise<boolean> {
  const inboxOpen = ctx.ports.inboxOpen;
  if (!inboxOpen) return true;
  const lastByPr = new Map<number, PrRun>();
  for (const r of ctx.db.runs({ projectId })) lastByPr.set(r.prNumber, r);
  let whole = true;
  for (const [prNumber, last] of lastByPr) {
    if (!ASKS.has(last.state) || !inboxOpen(verifyInboxId(projectId, prNumber))) continue;
    try {
      const read = await ctx.ports.github.read(projectId, prNumber);
      if (read.state === "open") continue;
      await settleClosedPr(ctx, projectId, prNumber, read.state === "merged");
    } catch (error) {
      whole = false;
      ctx.ports.log(
        `verification: #${prNumber}: settle a closed pull request: ${errorMessage(error)}`,
      );
    }
  }
  return whole;
}
