import { mostSevere, type RiskAssessment, risky } from "../policy/assessment";
import { outsideGuards } from "../policy/codeden-home";
import { namesCurrentFolder } from "../policy/current-folder";
import { hereLength, isWin, type PathContext, resolveAgainst } from "../policy/paths";
import { holdsSubstitution, holdsVariable } from "../policy/variables";
import { gluedHere } from "./here-glued";
import { changesLogin } from "./login-files";
import { runTimeRisk } from "./run-time-paths";
import { inSystemTemp } from "./system-temp";

/**
 * How much a change outside the session's own folders asks (§11.2). This module is CodeHarden's:
 * upstream's rules for writes, deletes and the folder a command runs in ask it in one line each,
 * once they know that a place isn't one the session may write.
 *
 * - An agent CLI's or the user's own sign-in: refused (`./login-files`).
 * - What every level guards (`outsideGuards`): every level asks, or CodeDen's home is refused.
 * - A place only known when the command runs: `./run-time-paths`.
 * - The system temp folders: Auto asks (`./system-temp`).
 * - Anywhere else: Auto and Full ask, as upstream.
 */
export function outsideVerdict(target: string, reason: string, ctx: PathContext): RiskAssessment {
  const outside: RiskAssessment = { risky: true, action: "outside_worktree", reason };
  if (changesLogin(target, ctx)) return { ...outside, always: true, login: true };
  // Below a folder a `cd` only names when it runs (`UNKNOWN_DIR`).
  if (resolveAgainst(target, ctx).includes("\0")) return runTimeRisk(reason, ctx);
  const guards = outsideGuards(target, ctx);
  if (!guards.codeden && !guards.always && inSystemTemp(target, ctx)) return risky("other", reason);
  return { ...outside, ...guards };
}

/** cmd's variables that `../policy/paths` knows. */
const KNOWN_CMD = /^%(?:USERPROFILE|TEMP|TMP|CODEDEN_HOME|CD)%/i;

/** True when nothing of `target` is known before the part only known when the command runs. */
function startsUnknown(target: string, ctx: PathContext): boolean {
  const value = target.trim().replace(/^["']/, "");
  if (hereLength(value, ctx) > 0) return false;
  // `$PWD../x` is a folder beside this one, which the rules can read (`./here-glued`).
  if (namesCurrentFolder(value)) return gluedHere(value, ctx) === value;
  if (isWin(ctx) && /^%[A-Za-z_]\w*%/.test(value)) return !KNOWN_CMD.test(value);
  if (!/^[$`(]/.test(value)) return false;
  const first = value.split(/[\\/]/, 1)[0] ?? "";
  return holdsVariable(first) || holdsSubstitution(first);
}

/**
 * The verdict on a change to `target`, which holds a value only known when the command runs. What
 * is written before that value still counts (`/etc/$NAME`, `~/$NAME`): `judge` gives the verdict on
 * the path as written, and the more severe of the two is kept.
 */
export function runTimeChange(
  target: string,
  reason: string,
  ctx: PathContext,
  judge: () => RiskAssessment,
): RiskAssessment {
  const risk = runTimeRisk(reason, ctx);
  return startsUnknown(target, ctx) ? risk : mostSevere([risk, judge()]);
}
