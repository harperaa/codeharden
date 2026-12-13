import { isCloudBackendId, type Session } from "@codeden/contracts";
import { REVIEW_WORK_KEY_PREFIX } from "./active-run";

/**
 * The write gate's one refusal for verification (`docs/codeharden-verification-design.md`
 * §3.1, "Every other sender is gated too"): an outside pull request's reviewer (a verification
 * reviewer started `read_only`) takes no message unless the fork's placement record confirms
 * it in a sandbox. A session with no placement record counts as on this computer. Read by
 * `hardenAssertWritable`, so restart recovery's continue message and a person's message are
 * refused too, and recovery ends the turn instead of resuming it on the home runner.
 */
export function outsideReviewerRefusal(
  session: Pick<Session, "workKey" | "autonomy"> | undefined,
  placement: string | undefined,
): string | null {
  if (!session?.workKey.startsWith(REVIEW_WORK_KEY_PREFIX) || session.autonomy !== "read_only") {
    return null;
  }
  if (placement === "docker" || (placement !== undefined && isCloudBackendId(placement))) {
    return null;
  }
  return "An outside pull request's reviewer runs only in a confirmed sandbox, and this one isn't in one, so it takes no message";
}
