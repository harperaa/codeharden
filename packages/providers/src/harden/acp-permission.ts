import type { AcpPermissionOption, AcpPermissionResult } from "../acp/protocol";

/**
 * CodeHarden: an ACP permission the policy refused carries the policy's reason on the answer
 * (`_meta.reason`). Upstream answers with the reject option alone. A real user reject stays a
 * reject with no policy reason.
 *
 * Cursor CLI 2026.11.17 reads only `outcome` and `optionId` and maps a reject to `User rejected`.
 * It ignores `_meta`, and a JSON-RPC error is a plain object so its catch reports `Request failed`.
 * After a Cursor policy denial, CodeDen therefore sends a follow-up prompt in the same turn that
 * carries the reason.
 */

/** Put the policy reason on a reject (or a cancel, when the agent offered no reject option). */
export function hardenPolicyDenial(
  answer: AcpPermissionResult,
  reason: string,
): AcpPermissionResult {
  return { ...answer, _meta: { reason } };
}

/** The reject answer for a policy denial, with the policy reason on `_meta`. */
export function hardenPolicyReject(
  options: readonly AcpPermissionOption[],
  select: (
    options: readonly AcpPermissionOption[],
    want: "allow" | "reject",
  ) => AcpPermissionResult,
  reason: string,
): AcpPermissionResult {
  return hardenPolicyDenial(select(options, "reject"), reason);
}

/**
 * The next prompt Cursor's model sees after a policy denial, in the same turn. Cursor's tool
 * result is still `User rejected`; this text is the channel that carries the policy reason.
 */
export function policyDenialFollowUp(reasons: readonly string[]): string {
  const unique = [...new Set(reasons.map((r) => r.trim()).filter(Boolean))];
  const lines = unique.map((reason) => `- ${reason}`).join("\n");
  return [
    "CodeDen refused a tool. This is a policy denial, not a user reject:",
    lines,
    "Do not retry the refused command or try another shell variant.",
  ].join("\n");
}
