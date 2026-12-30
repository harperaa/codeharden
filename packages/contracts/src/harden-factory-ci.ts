/**
 * What CodeHarden calls the factory's CI setting (`FactoryTuning.requireCi`), for every text that
 * names it: the setting itself, what a held pull request says and the question of the guided
 * setup. The rule behind it is `apps/server/src/harden/factory-ci.ts`.
 */
export const HARDEN_REQUIRE_CI_LABEL = "Require CI";

/** The setting's help. */
export const HARDEN_REQUIRE_CI_HELP =
  "A pull request without CI stops and waits for you. Off: a pull request can merge before any check has reported, even if the project has CI. Turn it on once you add CI. Failed checks always block merging.";
