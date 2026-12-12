import type { ApprovalAction, ItemOf } from "@codeden/contracts";
import type { RiskAssessment } from "../policy/assessment";

/**
 * CodeHarden: what an ACP or OpenCode read-only session does with a shell command the read-only
 * allowlist lets through. Upstream allows it outright, without the risk the classifier found, so a
 * read-only session ran reads that Auto asks about: an agent's or gh's login files, SSH keys,
 * `.env` files, a folder outside the worktree. Here it asks about exactly what Auto asks about
 * (every risky verdict), as Claude's read-only sessions already do (`../claude/permissions.ts`,
 * `gate`). CodeDen's own home and credentials are refused before this, as upstream has it.
 */
export function hardenReadOnlyShellAsk(
  risk: RiskAssessment,
): { kind: "ask"; action: ApprovalAction; reason: string } | undefined {
  if (!risk.risky) return undefined;
  return { kind: "ask", action: risk.action, reason: risk.reason };
}

type ApprovalItem = ItemOf<"approval_request">;

/**
 * The options of an ACP or OpenCode approval asked while the session is read-only: no "allow for
 * the session". A read-only session never uses a remembered approval, so offering one would
 * describe a grant it doesn't honour; and a grant recorded then would take effect, unasked, once
 * the level changes to Auto or Supervised. So only "allow once" and "deny" are offered.
 */
export function hardenReadOnlyScope(item: ApprovalItem, readOnly: boolean): ApprovalItem {
  if (!readOnly) return item;
  return { ...item, options: item.options.filter((option) => option !== "allow_session") };
}

/** Whether an answer remembers an approval for the session: only where it was offered. */
export function hardenRemembers(item: ApprovalItem, decision: string): boolean {
  return decision === "allow_session" && item.options.includes("allow_session");
}
