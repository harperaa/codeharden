import { z } from "zod";
import { Id } from "./common";

/**
 * Input of `wake_on_checks`: the caller asks that a session be woken when its pull request's
 * checks pass. A failure wakes the session without being asked.
 */
export const WakeOnChecksInput = z.object({
  /** The session to wake: a project manager names one of its project's; an agent's is its own. */
  sessionId: Id.optional().describe(
    "Project managers only: the agent session to wake. An agent session leaves it out.",
  ),
});
export type WakeOnChecksInput = z.infer<typeof WakeOnChecksInput>;

/** Who asked to hear when a pull request's checks pass. */
export const ChecksAsker = z.enum(["session", "pm"]);
export type ChecksAsker = z.infer<typeof ChecksAsker>;

/**
 * Pull request numbers a session is woken for when their checks pass, with who asked; kept with
 * the session's start metadata until the pass was told, so a restart doesn't lose it.
 */
export const ChecksAsked = z.record(z.string(), ChecksAsker);
export type ChecksAsked = z.infer<typeof ChecksAsked>;
