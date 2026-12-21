import { errorMessage } from "../../services/errors";
import type { VerificationPorts } from "./ports";
import type { VerificationRecordDb } from "./record-db";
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

/** Run states whose status on the head was left `pending` (an alert run's person: `failure`). */
const LEFT_PENDING = new Set(["needs_person", "error", "abandoned"]);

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
  if (!last || !LEFT_PENDING.has(last.state)) return;
  if (last.state === "needs_person" && last.trigger === "alert") return;
  await ctx.status.post(last, "error", closedStatusText(merged));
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
  const lastByPr = new Map<number, string>();
  for (const r of ctx.db.runs({ projectId })) lastByPr.set(r.prNumber, r.state);
  let whole = true;
  for (const [prNumber, state] of lastByPr) {
    if (!LEFT_PENDING.has(state) || !inboxOpen(verifyInboxId(projectId, prNumber))) continue;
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
