import type { ApprovalAction } from "@codeden/contracts";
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
