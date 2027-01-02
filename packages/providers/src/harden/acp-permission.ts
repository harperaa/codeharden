import type { AcpPermissionOption, AcpPermissionResult } from "../acp/protocol";

/**
 * CodeHarden: an ACP permission the policy refused carries the policy's reason on the answer
 * (`_meta.reason`). Upstream answers with the reject option alone. Agents that read `_meta` can
 * show that reason; Cursor CLI 2026.11.17 still maps a reject to `User rejected` and ignores
 * `_meta`. A real user reject stays a reject with no policy reason.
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
