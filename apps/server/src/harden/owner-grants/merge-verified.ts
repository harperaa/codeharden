import type { GithubPr, OwnerGrantCover } from "@codeden/contracts";
import { isActiveSession } from "@codeden/contracts";
import { ToolError } from "../../mcp/define";
import { agentSessionOf } from "../../mcp/tools/shared/helpers";
import { lastAssistantMessage } from "../../mcp/tools/shared/session-items";
import type { AppServices } from "../../services/container";
import { verdictHead } from "../../services/factory/approval";
import { VERIFICATION_STATUS_CONTEXT } from "../verification/ci";
import { type MergeGate, mergeGate } from "../verification/merge-gate";
import { verificationOf } from "../verification/routes";

/**
 * Verification's part of `merge_pull_request`: a merge waits for a passed verification of the
 * exact head while verification is on. When verification couldn't finish, the manager may name an
 * independent review instead, and gives the reason the record keeps.
 */

export interface OverrideInput {
  reason: string;
  reviewSessionId?: string | undefined;
}

/** What let the merge go on: a line for the owner, and the reason to record for an override. */
export interface Verified {
  note: string | null;
  override: string | null;
}

const at = (pr: GithubPr, head: string) => ({ projectId: pr.projectId, number: pr.number, head });

export function gateOf(s: AppServices, pr: GithubPr, head: string): MergeGate {
  const item = s.factory.ctx.store.items(pr.projectId).find((i) => i.pr?.number === pr.number);
  return mergeGate(
    verificationOf(s),
    { ...at(pr, head), now: new Date() },
    item ? { item, verdictHead: verdictHead(item) } : null,
  );
}

/** The one line a reviewer's last message has to end with. */
export const approvalLine = (head: string) => `APPROVED ${head}`;

/**
 * The independent review: another agent session of the project, finished, that neither opened the
 * pull request nor works on its branch, and whose last message ends with its approval of exactly
 * this head.
 */
function independentReview(
  s: AppServices,
  pr: GithubPr,
  head: string,
  id: string,
  sandboxed: boolean,
): string {
  const session = agentSessionOf(s, id, pr.projectId);
  if (sandboxed && !verificationOf(s).inSandbox(session.id)) {
    throw new ToolError(
      `#${pr.number} is an outside pull request: only a review by a session in a sandbox counts, and ${session.id} isn't in one. Nothing was merged.`,
    );
  }
  if (session.id === pr.sessionId || session.branch === pr.headBranch) {
    throw new ToolError(
      `Session ${session.id} made #${pr.number}, so its review isn't an independent one. Nothing was merged.`,
    );
  }
  if (isActiveSession(session)) {
    throw new ToolError(`The reviewer ${session.id} is still working. Nothing was merged.`);
  }
  const last = lastAssistantMessage(s.db, session)?.split("\n").at(-1)?.trim();
  if (last !== approvalLine(head)) {
    throw new ToolError(
      `The reviewer ${session.id} didn't approve this head: its last message has to end with the line "${approvalLine(head)}". Nothing was merged.`,
    );
  }
  return `session ${session.id}`;
}

/** Whether verification lets this head be merged; throws the reason when it doesn't. */
export function verifiedForMerge(
  s: AppServices,
  pr: GithubPr,
  head: string,
  input: OverrideInput | undefined,
  /** What the owner's words cover, as they were just checked. */
  covers: readonly OwnerGrantCover[],
): Verified {
  const gate = gateOf(s, pr, head);
  if (gate.state === "open") return { note: gate.note, override: null };
  if (gate.state === "wait") {
    throw new ToolError(`#${pr.number} isn't merged: ${gate.why}. Nothing was changed.`);
  }
  if (gate.needs.some((c) => !covers.includes(c))) {
    throw new ToolError(
      `#${pr.number} isn't merged: ${gate.why}. That was recorded while GitHub answered: call this again. Nothing was changed.`,
    );
  }
  if (!input) {
    throw new ToolError(
      `#${pr.number} isn't merged: ${gate.why}. You may merge it on its CI and an independent review: pass \`verificationOverride\` with your reason${gate.reviewed ? " (this head was approved by a reviewer already)" : ` and \`reviewSessionId\`, a finished session${gate.sandboxed ? " in a sandbox" : ""} that didn't work on it and whose last message ends with the line "${approvalLine(head)}"`}. It is recorded on the Verification page. Nothing was changed.`,
    );
  }
  const by = input.reviewSessionId
    ? independentReview(s, pr, head, input.reviewSessionId, gate.sandboxed)
    : gate.reviewed
      ? "the reviewer verification or the factory asked"
      : null;
  if (!by) {
    throw new ToolError(
      `#${pr.number} isn't merged: no independent review of this head is known. Name the reviewer in \`verificationOverride.reviewSessionId\`. Nothing was changed.`,
    );
  }
  return {
    note: `Merged without a passed verification: ${gate.why}. Reviewed by ${by}. Why: ${input.reason}`,
    override: `${input.reason} (${gate.why}; reviewed by ${by})`,
  };
}

/**
 * The pull request without verification's own status while that is only pending: one that couldn't
 * finish, or was switched off, leaves it so for good. The gate judges it from the record instead.
 */
export function withoutPendingVerification(pr: GithubPr): GithubPr {
  const { checks } = pr.checks;
  const kept = checks.filter(
    (c) => c.name !== VERIFICATION_STATUS_CONTEXT || c.status === "completed",
  );
  const left = checks.length - kept.length;
  if (left === 0) return pr;
  const { total, pending } = pr.checks;
  return {
    ...pr,
    checks: { ...pr.checks, checks: kept, total: total - left, pending: pending - left },
  };
}
