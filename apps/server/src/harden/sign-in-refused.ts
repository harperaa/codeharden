import type { ErrorInfo } from "@codeden/contracts";

/** What a failure the provider classified as a sign-in refusal begins with. */
export const SIGN_IN_REFUSED = "The provider refused the sign-in";

/**
 * The text of a run's failure for the session's Inbox card (the fork's call sites in the turn
 * and process reducers): a failure the provider classified as a sign-in refusal (`auth`: a 401
 * or 403 from its API, a CLI that says it isn't logged in) says so first, so a damaged or expired
 * token, for example one pasted for sandboxes, reads as that and not as an unexplained failure.
 * Anything else is the provider's own message, unchanged.
 */
export function runFailedText(
  error: Pick<ErrorInfo, "kind" | "message"> | null | undefined,
  fallback: string,
): string {
  const message = error?.message || fallback;
  if (error?.kind !== "auth" || message.startsWith(SIGN_IN_REFUSED)) return message;
  return `${SIGN_IN_REFUSED}: ${message}`;
}
