/**
 * The factory's CI rule, kept as CodeHarden has it.
 *
 * Upstream's next factory reads a repository's workflows and branch rules, and when it finds no
 * CI that applies to a pull request ("absent") it merges the pull request without checks, even
 * with "Require CI" on. It also takes items an earlier build left stuck because CI could never
 * run and puts them back into verification by itself.
 *
 * CodeHarden keeps the earlier rule: with "Require CI" on, a pull request merges only on checks
 * GitHub reported. One that no CI applies to waits out the CI grace period and is then stuck,
 * and the person decides (turn Actions or a workflow on and retry, or turn "Require CI" off). An
 * item stuck for that stays stuck until the person retries it.
 *
 * Nothing here imports upstream's factory, so the module is valid on either side of the sync;
 * the sync's merge adds one line to upstream's `ci-watch.ts` (`inspectCi`) and one to its
 * `legacy-ci.ts` (`legacyCiWait`) that ask it.
 */

/** Fits upstream's verification decision about CI (`services/factory/ci-watch.ts`, `Decision`). */
export type HardenCiDecision = { wait: string } | { wait: string; stuck: string; action: string };

export const HARDEN_NO_CI_WAIT = "No CI applies to this pull request, and the factory requires CI.";

/** Starts with the reason the factory has always given, so the person sees the same words. */
export const HARDEN_NO_CI_STUCK =
  "CI can never run on this repository: GitHub Actions are turned off, or no workflow applies to this pull request";

export const HARDEN_NO_CI_ACTION =
  'Turn GitHub Actions (or a workflow for this branch) on and retry the item, or turn off "Require CI" in the factory settings.';

/**
 * What the factory does with a pull request no CI applies to, or null for upstream's own
 * decision. With "Require CI" on it never merges without checks: it waits for the grace period,
 * then the item is stuck and goes to the person. With it off, upstream skips the CI check, as the
 * factory always did.
 */
export function hardenNoCiDecision(
  expected: string | undefined,
  requireCi: boolean,
  timedOut: boolean,
): HardenCiDecision | null {
  if (expected !== "absent" || !requireCi) return null;
  return timedOut
    ? { wait: HARDEN_NO_CI_WAIT, stuck: HARDEN_NO_CI_STUCK, action: HARDEN_NO_CI_ACTION }
    : { wait: HARDEN_NO_CI_WAIT };
}

/**
 * Whether an item an earlier build left stuck because CI could never run stays stuck until the
 * person retries it. Always true in CodeHarden: upstream's `legacyCiWait` asks it first and
 * answers no, so the factory neither shows "will recheck" on it nor puts it back by itself.
 */
export function hardenKeepsStuckCi(): boolean {
  return true;
}
