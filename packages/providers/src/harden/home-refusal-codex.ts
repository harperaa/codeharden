import type { ApprovalContext, ApprovalItem } from "../codex/approval-context";
import type { RiskAssessment } from "../policy/assessment";
import { homeRefusal } from "./home-refusal";

/**
 * Codex's side of `./home-refusal`: a request on CodeDen's own home is declined by policy at every
 * level, recorded in the transcript with the reason (`decidedBy: "policy"`, never waited on), as
 * `approvedByPolicy` records what a level allows. True when it was refused; the caller then
 * declines it. Codex's answer to a declined request carries no message, so the agent sees the
 * refusal without the reason; the person sees it in the transcript. Called in one line before
 * each `approvedByPolicy` in `../codex/approvals`.
 */
export function codexHomeRefused(
  ac: ApprovalContext,
  p: { threadId: string; turnId: string },
  item: ApprovalItem,
  risk: RiskAssessment,
): boolean {
  const refused = homeRefusal(risk);
  if (!refused) return false;
  ac.broker.record(ac.ctx(p.threadId, p.turnId), {
    ...item,
    status: "completed",
    reason: refused,
    decision: "deny",
    decidedBy: "policy",
  });
  return true;
}
