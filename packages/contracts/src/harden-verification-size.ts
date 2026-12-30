import { z } from "zod";
import { Id, Timestamp } from "./common";

/**
 * An allowance for one pull request over the size limit, outside the factory
 * (`docs/codeharden-verification-mode.md`, "A pull request over the size limit"), given by a
 * project manager, the orchestrator or the owner. The factory's own items keep
 * `factory_allow_large_change`. It covers size only, up to a recorded ceiling.
 */

/** Longest reason, as for `factory_allow_large_change`. */
export const VERIFICATION_SIZE_REASON_MAX = 500;

/** Why it may be this large. */
const Reason = z.string().trim().min(1).max(VERIFICATION_SIZE_REASON_MAX);

/**
 * The `allow_large_pull_request` tool: the pull request by its number, or, before it exists (a
 * preflight's size failure), the session that is about to open it.
 */
export const AllowLargePullRequestInput = z
  .object({
    projectId: Id.optional().describe(
      "The project's id (orchestrator only; a PM works on its own project)",
    ),
    number: z.int().positive().optional(),
    sessionId: Id.optional(),
    reason: Reason,
  })
  .refine((v) => (v.number === undefined) !== (v.sessionId === undefined), {
    message: "Pass the pull request's number, or the session that will open it, not both",
  });
export type AllowLargePullRequestInput = z.infer<typeof AllowLargePullRequestInput>;

/** `POST …/projects/:id/prs/:n/allow-size`: the owner allows it, on this computer only. */
export const VerificationAllowSizeRequest = z.strictObject({ reason: Reason });
export type VerificationAllowSizeRequest = z.infer<typeof VerificationAllowSizeRequest>;

/** What was recorded, as a sentence. */
export const VerificationAllowSizeResult = z.object({ text: z.string() });
export type VerificationAllowSizeResult = z.infer<typeof VerificationAllowSizeResult>;

/** Who allowed it: a project manager's or the orchestrator's session, or the owner (`person`). */
export const VerificationSizeAllowedBy = z
  .object({ kind: z.enum(["pm", "orchestrator", "person"]), sessionId: Id.nullable() })
  .refine((v) => (v.kind === "person") === (v.sessionId === null), {
    message: "A session's allowance names the session; a person's has none",
  });
export type VerificationSizeAllowedBy = z.infer<typeof VerificationSizeAllowedBy>;

/** A change's size as the size check counts it. */
export const VerificationChangeSize = z.object({
  lines: z.int().nonnegative(),
  files: z.int().nonnegative(),
});
export type VerificationChangeSize = z.infer<typeof VerificationChangeSize>;

/**
 * `size.allowed`: who allowed it, for what, why and up to which size. One given for a session has
 * no pull request yet; the first oversized pull request that session opens takes it, recorded as
 * a second row with the number and `carriedFrom`, so it covers one pull request only.
 */
export const VerificationSizeAllowance = z
  .object({
    id: Id,
    projectId: Id,
    prNumber: z.int().positive().nullable(),
    /** The session that opens or opened the pull request; null when it isn't known. */
    sessionId: Id.nullable(),
    reason: z.string().min(1).max(VERIFICATION_SIZE_REASON_MAX),
    allowedBy: VerificationSizeAllowedBy,
    /** The size when it was allowed. */
    measured: VerificationChangeSize,
    /** It covers the change up to this size (the measured one plus 20%); past it, not. */
    ceiling: VerificationChangeSize,
    /** The session's allowance this pull request took; null when it was given for the number. */
    carriedFrom: Id.nullable(),
    at: Timestamp,
  })
  .refine((v) => v.prNumber !== null || (v.sessionId !== null && v.carriedFrom === null), {
    message: "An allowance names a pull request, or the session that will open it",
  });
export type VerificationSizeAllowance = z.infer<typeof VerificationSizeAllowance>;
