import { type RiskAssessment, touchesCodeden } from "../policy/assessment";

/**
 * What an agent never has a reason to touch is refused at every permission level (§11.2, #235):
 * CodeDen's own home, and the sign-ins of the agent CLIs and the user. This module is CodeHarden's:
 * each provider's policy asks `homeRefusal` in one line, next to its read-only refusal.
 *
 * Upstream asks the user about both at every level (and refuses the home for read-only sessions).
 * Here such a call is refused outright, Unrestricted included, with a reason the agent can act on,
 * so nobody is asked and the work goes on. Which calls count is the classifier's verdict:
 *
 * - `codeden: true` (`touchesCodeden`): CodeDen's database, settings, logs, credentials, the
 *   orchestrator's folder and other sessions' worktrees. The session's own worktree and, for
 *   reading, its own artifacts folder are not part of the home; a path the classifier couldn't
 *   finish checking against the home is.
 * - `login: true`: `./login-files` says which files.
 */

/** What the agent is told, after the classifier's reason. */
const STAY_INSIDE =
  "CodeDen's own home (its database, settings, credentials, the orchestrator's folder and other sessions' worktrees) is off limits at every permission level. Keep every command inside your own worktree (put scratch files in a `.tmp/` folder there) and use the CodeDen tools for CodeDen's state.";
const LEAVE_SIGN_INS =
  "The files that hold a sign-in of an agent CLI or of the user are off limits at every permission level. Run the tool itself instead (`gh`, `git`, `npm` and the agent CLIs read their own sign-in). When a sign-in is missing, say so and ask the user to sign in. For another file in such a folder, name exactly that file.";

let refuse = true;

/** The refusal of a verdict on CodeDen's own home or a sign-in, or undefined for any other. */
export function homeRefusal(risk: RiskAssessment): string | undefined {
  if (!refuse || !risk.risky) return undefined;
  if (touchesCodeden(risk)) return `Refused: ${risk.reason}. ${STAY_INSIDE}`;
  return risk.login ? `Refused: ${risk.reason}. ${LEAVE_SIGN_INS}` : undefined;
}

/**
 * Ask about these as upstream does (true) instead of refusing them (false, the product's), for the
 * tests of upstream's asks only. Nothing in the product calls this
 * (`test/harden-own-worktree.test.ts` checks it); a test that turns it on turns it off after.
 */
export function askAboutCodedenHomeInTests(on: boolean): void {
  refuse = !on;
}
