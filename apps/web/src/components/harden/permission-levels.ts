/**
 * CodeHarden does not offer the Unrestricted permission level (`docs/harden/UPSTREAM-DEVIATIONS.md`):
 * the server refuses it and runs a session asked for it at Full, and no level picker lists it.
 *
 * Every picker (Settings › Autonomy, a project's settings, the New session draft, a session's
 * Permissions, an automation's) lists `AUTONOMY_LEVELS` (`components/thread/autonomy.tsx`), which
 * goes through `hardenOfferedLevels`. A confirmation for the level (upstream's
 * `useUnrestrictedConfirm`) opens only when it is chosen, so it never opens.
 *
 * Duck-typed: the level is compared as a plain string, so this is the same before and after a
 * contracts schema that names it.
 */

/** The level CodeHarden does not offer, as upstream names it. */
export const HARDEN_UNRESTRICTED_LEVEL = "unrestricted";

/** `levels` in their order, without Unrestricted. */
export function hardenOfferedLevels<T extends string>(levels: readonly T[]): T[] {
  return levels.filter((level) => level !== HARDEN_UNRESTRICTED_LEVEL);
}
