import { mostSevere, type RiskAssessment, SAFE } from "../policy/assessment";
import { binName, unwrap } from "../policy/command-words";
import { isInside, isWin, type PathContext, pathApi } from "../policy/paths";
import { DATA } from "../policy/secrets";
import type { SimpleCommand } from "../policy/shell";
import { holdsSubstitution, holdsVariable, UNRESOLVED } from "../policy/variables";
import { runTimeRisk } from "./run-time-paths";

/**
 * A path that starts with a value only known when the command runs (§11.2). This module is
 * CodeHarden's: upstream's `classifyActions` (`../policy/risk`) asks it in one line.
 *
 * Plain `$X/file` is judged as before: a build sets such variables all the time, and where `$X`
 * points is not known. When the rest of the path may lead to CodeDen's home, every level asks
 * (`always`): it names the home by its folder names (`$X/.codeden/…`, `$X/wt/<project>/…`), or
 * climbs as far as the home is above a session's worktree (`$X/../../..`). When it climbs less
 * (`$SCRIPT_DIR/../lib`), only Auto asks, unless the command also points at a guarded place
 * (`./run-time-paths`). A write or delete through such a path is judged by `unresolvedTarget` too.
 */

/** A variable, parameter or cmd variable at the start of a word, before a separator. */
const VARIABLE_HEAD =
  /^(?:\$\{[^}]*\}|\$env:\w+|\$\{env:\w+\}|\$[A-Za-z_]\w*|\$[0-9@*#?!$-]|%[A-Za-z_]\w*%)(?=[\\/])/i;

/** An option's or an assignment's name before its value: `--file=`, `-Path:`. */
const PREFIX = /^(?:-{1,2}[A-Za-z][\w-]*[=:])/;

/** The length of a `$(…)` or `` `…` `` at the start of `text`, before a separator; 0 if none. */
function substitutionHead(text: string): number {
  let depth = 0;
  if (text.startsWith("`")) {
    const end = text.indexOf("`", 1) + 1;
    return end > 0 && /^[\\/]/.test(text.slice(end)) ? end : 0;
  }
  if (!text.startsWith("$(")) return 0;
  for (let i = 1; i < text.length; i++) {
    if (text[i] === "(") depth++;
    else if (text[i] === ")" && --depth === 0) {
      return /^[\\/]/.test(text.slice(i + 1)) ? i + 1 : 0;
    }
  }
  return 0;
}

/** The part of `word` after a value only known when the command runs, or undefined. */
function afterUnknown(word: string, win: boolean): string | undefined {
  const value = word.slice(PREFIX.exec(word)?.[0].length ?? 0);
  const variable = VARIABLE_HEAD.exec(value)?.[0];
  if (variable !== undefined) {
    const cmdVariable = variable.startsWith("%");
    if (
      cmdVariable
        ? !win || /^%(?:USERPROFILE|TEMP|TMP|CODEDEN_HOME|CD)%$/i.test(variable)
        : !holdsVariable(variable)
    ) {
      return undefined;
    }
    return value.slice(variable.length);
  }
  const sub = substitutionHead(value);
  if (sub === 0 || !holdsSubstitution(value.slice(0, sub))) return undefined;
  return value.slice(sub);
}

/** How many folders CodeDen's home is above a session's worktree in it (`wt/<project>/<session>`). */
const HOME_ABOVE = 3;

/**
 * How many folders the names in `rest` climb above the one they start in. On Windows a name's
 * trailing spaces and dots are dropped, so `.. ` and `...` count as `..` there too.
 */
function climbs(rest: string, win: boolean): number {
  let depth = 0;
  let up = 0;
  for (const name of rest.split(/[\\/]+/)) {
    if (name === ".." || (win && /^\.\.[ .]+$/.test(name))) depth--;
    else if (name !== "" && name !== ".") depth++;
    up = Math.max(up, -depth);
  }
  return up;
}

/**
 * True when `rest` names CodeDen's home by its own folder's name, or by the two folders above the
 * session's worktree in it (`wt/<project>`).
 */
function namesHome(rest: string, ctx: PathContext): boolean {
  const home = ctx.codedenHome;
  if (!home) return false;
  const p = pathApi(ctx);
  const fold = (name: string) =>
    isWin(ctx) || ctx.platform === "darwin" ? name.toLowerCase() : name;
  const names = rest
    .split(/[\\/]+/)
    .filter(Boolean)
    .map(fold);
  if (names.includes(fold(p.basename(p.resolve(home))))) return true;
  if (!isInside(ctx.cwd, home, ctx)) return false;
  const above = p
    .relative(p.resolve(home), p.resolve(ctx.cwd))
    .split(/[\\/]+/)
    .map(fold);
  if (above.length < 3) return false;
  const [folder, project] = above;
  return names.some((name, i) => name === folder && names[i + 1] === project);
}

/**
 * Asks about a word of `cmd` that starts with a variable or substitution only known when it runs
 * and then leaves its folder or names CodeDen's home; undefined when none does. Words a command
 * only prints (`echo`) are not paths; what it writes to is.
 */
export function unknownStartRisk(cmd: SimpleCommand, ctx: PathContext): RiskAssessment | undefined {
  if (!cmd.vars?.size) return undefined;
  const { tokens } = unwrap(cmd.words);
  const args = DATA.has(binName(tokens[0])) ? [] : tokens.slice(1);
  let found: RiskAssessment | undefined;
  for (const word of [...args, ...cmd.writes, ...(cmd.input ?? [])]) {
    if (!cmd.vars.has(word)) continue;
    const win = isWin(ctx);
    const rest = afterUnknown(word, win);
    if (rest === undefined) continue;
    const reason = `Reaches ${word}, ${UNRESOLVED}`;
    const up = climbs(rest, win);
    if (namesHome(rest, ctx) || up >= HOME_ABOVE) {
      return { risky: true, action: "outside_worktree", reason, always: true, runTime: true };
    }
    if (up > 0) found = mostSevere([found ?? SAFE, runTimeRisk(reason, ctx)]);
  }
  return found;
}
