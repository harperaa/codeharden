import { type RiskAssessment, touchesCodeden } from "../policy/assessment";

/**
 * CodeDen's own home is refused at every permission level (§11.2, #235). This module is
 * CodeHarden's: each provider's policy asks `homeRefusal` in one line, next to its read-only
 * refusal of the same verdict.
 *
 * Upstream asks the user about anything an agent does in CodeDen's home (its database, settings,
 * logs, credentials, the orchestrator's folder and other sessions' worktrees) at every level, and
 * refuses it only for read-only sessions. In CodeHarden every session stays inside its own
 * worktree, so such a call is refused outright, Full included, with a reason the agent can act on
 * instead of waiting on an approval nobody may be there to give. Which calls count is the
 * classifier's verdict (`codeden: true`, `touchesCodeden`), unchanged: the session's own worktree
 * and, for reading, its own artifacts folder are not part of the home; a path the classifier
 * couldn't finish checking against the home is.
 */

/** What the agent is told, after the classifier's reason. */
const STAY_INSIDE =
  "CodeDen's own home (its database, settings, credentials, the orchestrator's folder and other sessions' worktrees) is off limits at every permission level. Keep every command inside your own worktree (put scratch files in a `.tmp/` folder there) and use the CodeDen tools for CodeDen's state.";

let refuse = true;

/** The refusal of a verdict on CodeDen's own home, or undefined for any other verdict. */
export function homeRefusal(risk: RiskAssessment): string | undefined {
  if (!refuse || !risk.risky || !touchesCodeden(risk)) return undefined;
  return `Refused: ${risk.reason}. ${STAY_INSIDE}`;
}

/**
 * Ask about CodeDen's own home as upstream does (true) instead of refusing it (false, the
 * product's), for the tests of upstream's asks only. Nothing in the product calls this
 * (`test/harden-own-worktree.test.ts` checks it); a test that turns it on turns it off after.
 */
export function askAboutCodedenHomeInTests(on: boolean): void {
  refuse = !on;
}
