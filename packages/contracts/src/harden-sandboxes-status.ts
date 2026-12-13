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

/** A provider account's plan id, as its driver names them (Vercel: `hobby`, `pro`, `enterprise`). */
export const CloudPlanId = z
  .string()
  .min(1)
  .max(32)
  .regex(/^[a-z][a-z0-9-]*$/);
export type CloudPlanId = z.infer<typeof CloudPlanId>;

/**
 * A provider account's plan where it changes what CodeHarden counts or allows (Vercel: data
 * transfer's price and the longest run), for the backend's card. The plan read from the
 * provider wins; while it can't be read, the one a person stated on this computer is used
 * exactly as a read one would be; with neither, the backend stays cautious (`effective` null).
 */
export const CloudAccountPlan = z.object({
  /** The plans a person may state, in order. */
  options: z.array(z.object({ id: CloudPlanId, label: z.string().min(1).max(64) })).min(1),
  /** The plan read from the provider at its last check; null when it couldn't be read. */
  read: CloudPlanId.nullable(),
  /**
   * Why the last read failed, safe to show (an HTTP status and what it likely means, never a
   * credential); null when it was read or wasn't tried.
   */
  readFailure: z.string().max(300).nullable(),
  /** The plan a person stated (`CloudBackendSettings.statedPlan`); null when none. */
  stated: CloudPlanId.nullable(),
  /** The plan in use: the read one, else the stated one; null for neither (cautious). */
  effective: CloudPlanId.nullable(),
  /** Where `effective` comes from. */
  source: z.enum(["read", "stated", "unknown"]),
  /** What the plan changes, one line. */
  effect: z.string().min(1).max(300),
});
export type CloudAccountPlan = z.infer<typeof CloudAccountPlan>;

/** Where a plan in use came from: the read one wins, then the stated one. Pure. */
export function effectiveCloudPlan(
  read: CloudPlanId | null,
  stated: CloudPlanId | null,
): { effective: CloudPlanId | null; source: CloudAccountPlan["source"] } {
  if (read) return { effective: read, source: "read" };
  if (stated) return { effective: stated, source: "stated" };
  return { effective: null, source: "unknown" };
}
