import type { VerificationCiChecks } from "@codeden/contracts";
import { ciNamesFromMerged, type HeadChecks, VERIFICATION_STATUS_CONTEXT } from "./ci";

/**
 * How a project's CI check list is filled by code (`docs/codeharden-verification-design.md`
 * §3.2, "How the list is filled"). A list a person set is never changed. Otherwise the default
 * branch's required status checks are the list; when it requires none, the GitHub Actions checks
 * that reported on every recently merged pull request are. A list code filled is filled again on
 * later passes, so a list filled under an older rule heals by itself.
 */

/** A status check the default branch requires (branch protection or a ruleset). */
export interface RequiredCheck {
  context: string;
  /** The GitHub App it must come from; null: any check run or commit status of that name. */
  appId: number | null;
}

/** How often a list code filled is read again from GitHub, per project. */
export const CI_LIST_REFILL_MS = 60 * 60_000;

/**
 * The list from the required checks, in order, once each; null when none are required.
 * Verification's own status is never listed: it would wait on the status verification posts.
 */
export function ciChecksFromRequired(
  required: readonly RequiredCheck[],
): Pick<VerificationCiChecks, "names" | "appIds"> | null {
  const names: string[] = [];
  // No prototype: a check named `constructor` or `__proto__` is a plain key.
  const appIds: Record<string, number> = Object.create(null);
  for (const check of required) {
    const name = check.context.trim();
    if (!name || name.length > 200 || name === VERIFICATION_STATUS_CONTEXT) continue;
    if (!names.includes(name)) names.push(name);
    // Required with an app by one rule and with any source by another: the app one holds too.
    if (check.appId !== null && check.appId > 0 && !Object.hasOwn(appIds, name)) {
      appIds[name] = check.appId;
    }
  }
  if (names.length === 0) return null;
  return { names: names.slice(0, 100), appIds };
}

/** Whether two lists are the same (an absent `appIds` is an empty one). */
export function sameCiChecks(a: VerificationCiChecks | null, b: VerificationCiChecks | null) {
  const norm = (c: VerificationCiChecks | null) =>
    c && JSON.stringify([c.names, c.source, c.confirmedAt, Object.entries(c.appIds ?? {}).sort()]);
  return norm(a) === norm(b);
}

/**
 * The list code would write now, or null to leave the current one as it is: a person's list,
 * nothing found, or the same list again. `required` throws when GitHub couldn't say (or is
 * absent): then a list already filled from branch protection is kept, and any other is filled
 * from merged pull requests.
 */
export async function deriveCiChecks(
  current: VerificationCiChecks | null,
  read: {
    required?: () => Promise<RequiredCheck[]>;
    merged: () => Promise<HeadChecks[]>;
  },
): Promise<VerificationCiChecks | null> {
  if (current?.source === "person") return null;
  let next: VerificationCiChecks | null = null;
  let protection: RequiredCheck[] | null = null;
  try {
    if (read.required) protection = await read.required();
  } catch {
    protection = null;
  }
  const fromRequired = protection ? ciChecksFromRequired(protection) : null;
  if (fromRequired) {
    next = { ...fromRequired, source: "branch_protection", confirmedAt: null };
  } else if (protection === null && current?.source === "branch_protection") {
    // The read failed: a required check isn't dropped on a transient error.
    return null;
  } else {
    const names = ciNamesFromMerged(await read.merged().catch(() => []));
    if (names.length === 0) return null;
    next = { names, source: "merged_prs", confirmedAt: null };
  }
  return sameCiChecks(next, current) ? null : next;
}
