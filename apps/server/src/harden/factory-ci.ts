import { type FactoryLoop, HARDEN_REQUIRE_CI_LABEL, type Project } from "@codeden/contracts";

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

/** The two ways out, the same ones the guided setup offers (`factory-setup-ci.ts`). */
const WAYS_OUT = `Add a CI workflow that runs on pull requests, or turn off "${HARDEN_REQUIRE_CI_LABEL}" for this project in its factory settings`;

/** On the item's CI check, while it waits and after it stopped. */
export const HARDEN_NO_CI_WAIT = `No CI applies to this pull request, and the factory requires CI. ${WAYS_OUT}.`;

/** Starts with the reason the factory has always given, so the person sees the same words. */
export const HARDEN_NO_CI_STUCK =
  "CI can never run on this repository: GitHub Actions are turned off, or no workflow applies to this pull request";

/** In the inbox and to the project manager, after the reason. */
export const HARDEN_NO_CI_ACTION = `${WAYS_OUT}. Then retry the item. If the project has a workflow, check that GitHub Actions are on.`;

/** In the orchestrator's guide (`factory-guide.ts`): the CI check, and the setup's step about it. */
export const HARDEN_GUIDE_CI_CHECK = `the project's CI (one without CI stops there, unless "${HARDEN_REQUIRE_CI_LABEL}" is off for the project)`;
export const HARDEN_SETUP_CI_STEP =
  "When the answer has a `ci` note, the project has no CI and its pull requests would stop: say so, and let them choose with `choose_missing_ci`. If they add CI, that is the first change, and the one below comes after it has merged.";

/**
 * Whether "Require CI" holds for a project. It is about the checks GitHub runs, so it doesn't for
 * a project without a GitHub repository: CodeDen checks such a project's changes itself, with the
 * commands in its `.codeden/project.json`. One that lists none has nothing to wait for, and its
 * factory settings don't show the switch, so upstream's own decision stands there.
 */
export function hardenRequiresCi(
  loop: Pick<FactoryLoop, "tuning">,
  project: Pick<Project, "kind">,
): boolean {
  return loop.tuning.requireCi && project.kind === "github";
}

/**
 * What the factory does with a pull request no CI applies to, or null for upstream's own
 * decision. With "Require CI" on it never merges without checks: it waits for the grace period,
 * then the item is stuck and goes to the person. With it off, upstream skips the CI check whenever
 * no check has reported yet, in a project with CI too, as the factory always did.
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
