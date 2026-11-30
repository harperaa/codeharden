import { z } from "zod";
import { BackendStatusCode } from "./execution";
import { CloudBackendId } from "./harden-sandboxes";

/**
 * Why a cloud backend can or can't be used: upstream's `BackendStatusCode`s, plus
 * - `not_configured`: it has no credentials or settings yet;
 * - `signed_out`: its credentials were refused;
 * - `plan_limit`: the provider account's plan doesn't allow what CodeHarden needs, or is used up;
 * - `needs_decision`: building it waits on the owner (`docs/codeharden-cloud-sandboxes.md` §14);
 * - `turned_off`: a person turned it off on the Sandboxes page.
 */
export const CloudBackendStatusCode = z.enum([
  ...BackendStatusCode.options,
  "not_configured",
  "signed_out",
  "plan_limit",
  "needs_decision",
  "turned_off",
]);
export type CloudBackendStatusCode = z.infer<typeof CloudBackendStatusCode>;

/**
 * Whether a cloud backend can be used now, with the reason and the fix when not
 * (`CloudSandboxDriver.test`). Shaped like upstream's `BackendStatus`, which the execution API
 * reports: a code upstream doesn't know is reported there as `detect_failed`, with the reason.
 */
export const CloudBackendStatus = z.object({
  backend: CloudBackendId,
  available: z.boolean(),
  code: CloudBackendStatusCode,
  /** The provider's API or SDK version, when known. */
  version: z.string().nullable(),
  /** Why it isn't available, safe to show (never a credential); null when it is. */
  reason: z.string().nullable(),
  /** What the user can do about it; null when there is nothing to do. */
  fix: z.string().nullable(),
  /**
   * What the check found about the account, safe to show: the plan and its run cap, e.g. "Pro
   * plan: runs up to 24 h". Absent when the backend can't say.
   */
  detail: z.string().max(500).nullable().optional(),
});
export type CloudBackendStatus = z.infer<typeof CloudBackendStatus>;
