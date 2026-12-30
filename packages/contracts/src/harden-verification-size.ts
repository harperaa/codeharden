import { z } from "zod";
import { Id, Timestamp } from "./common";

/**
 * A project manager's allowance for one pull request over the size limit, outside the factory
 * (`docs/codeharden-verification-mode.md`, "A pull request over the size limit"). The factory's
 * own items keep `factory_allow_large_change`. It covers size only.
 */

/** Longest reason, as for `factory_allow_large_change`. */
export const VERIFICATION_SIZE_REASON_MAX = 500;

/**
 * The PM's `allow_large_pull_request` tool: the pull request by its number, or, before it exists
 * (a preflight's size failure), the session that is about to open it.
 */
export const AllowLargePullRequestInput = z
  .object({
    number: z.int().positive().optional(),
    sessionId: Id.optional(),
    reason: z.string().trim().min(1).max(VERIFICATION_SIZE_REASON_MAX),
  })
  .refine((v) => (v.number === undefined) !== (v.sessionId === undefined), {
    message: "Pass the pull request's number, or the session that will open it, not both",
  });
export type AllowLargePullRequestInput = z.infer<typeof AllowLargePullRequestInput>;

/**
 * `size.allowed`: who allowed it, for what and why. One given for a session has no pull request
 * yet; the first oversized pull request that session opens takes it, recorded as a second row
 * with the number and `carriedFrom`, so it covers one pull request only.
 */
export const VerificationSizeAllowance = z
  .object({
    id: Id,
    projectId: Id,
    prNumber: z.int().positive().nullable(),
    /** The session that opens or opened the pull request; null when it isn't known. */
    sessionId: Id.nullable(),
    reason: z.string().min(1).max(VERIFICATION_SIZE_REASON_MAX),
    /** The PM session that allowed it. */
    allowedBy: Id,
    /** The session's allowance this pull request took; null when it was given for the number. */
    carriedFrom: Id.nullable(),
    at: Timestamp,
  })
  .refine((v) => v.prNumber !== null || (v.sessionId !== null && v.carriedFrom === null), {
    message: "An allowance names a pull request, or the session that will open it",
  });
export type VerificationSizeAllowance = z.infer<typeof VerificationSizeAllowance>;
