import { CODEDEN_CREDENTIAL_FILES } from "@codeden/contracts";
import type { RiskAssessment } from "../policy/assessment";
import { LOGIN_FILE_NAMES } from "../policy/login-names";
import {
  homeOf,
  isTempRoot,
  isUnknownDir,
  isWin,
  isWritable,
  type PathContext,
  pathApi,
} from "../policy/paths";
import { outsideNamedIn } from "./named-outside";

/**
 * Places only known when a command runs (§11.2). This module is CodeHarden's.
 *
 * `rm -rf "$OUT"`, `cd "$DIR" && make` and `> "$LOG"` change a place the command's text doesn't say.
 * Builds and scripts do that all the time, so such a change is an ordinary risk: Auto asks, Full
 * and Unrestricted run it (`runTimeRisk`). When the same command also points at a place every level
 * guards (CodeDen's home, an agent CLI's or the user's own sign-in, or the user's home that holds
 * them), the two may meet, so every level asks, as upstream does for all of them.
 *
 * `namesGuardedPlace` is that question. It reads the text, not the paths, and is generous: a home
 * variable, `~` or a folder's name anywhere in the command is enough. The session's own folders,
 * which may lie in CodeDen's home, and an ordinary folder of the user's home (`~/projects/x`)
 * don't count, unless the command also climbs (`..`).
 */

/** The user's home, as a command writes it: `~` or a variable. Read in lower case. */
const HOME_FORMS = String.raw`(?:(?<![\w./~-])~|\$home(?!\w)|\$\{home\}|\$\{?(?:env:)?(?:userprofile|homepath)\}?|%(?:userprofile|homepath)%)`;

/** Names in the user's home that hold a sign-in, or that hold a folder that does. */
const GUARDED_NAMES = String.raw`\.(?:codex|claude|gemini|cursor|agents|config|local|ssh|gnupg|aws|docker|kube|netrc|npmrc|pypirc|git-credentials)|_netrc|library|appdata`;

/** What points at a guarded place wherever it stands. Read in lower case. */
const GUARDED = new RegExp(
  [
    HOME_FORMS,
    // The variables that say where CodeDen or an agent CLI keeps its files.
    String.raw`(?:codeden|codex|gemini_cli)_home|claude_config|gh_config|cursor_config|\bxdg_|appdata|\bhomedrive\b`,
    // Another way to the home: its owner's name, the account database, a language's own call.
    String.raw`%username%|env:username|\b(?:whoami|getent|dscl|logname)\b|/etc/passwd`,
    String.raw`homedir|path\.home|expanduser|dir\.home|getfolderpath`,
    // The sign-in folders themselves and CodeDen's own, in any place.
    String.raw`\.(?:codeden|codeharden|codex|claude|gemini|cursor|ssh|gnupg|aws|kube)(?![\w-])`,
    // A folder cut from the current one's path (not its name, `${PWD##*/}`), the folder before
    // this one, and the repository's other worktrees.
    String.raw`\$\{pwd(?:[%/]|:(?![-=+?]))|oldpwd|\bworktree\s+list\b|split-path`,
    // The folder above the session's temp folder (`${TMPDIR%/}` is that folder itself).
    String.raw`\bdirname\s+(?:--\s+)?["']?\$\{?(?:tmpdir|tmp|temp)(?!\w)|\$\{(?:tmpdir|tmp|temp)%%?/[^}]`,
    // Where npm keeps its sign-in.
    "userconfig",
  ].join("|"),
);
/** The user's name in a POSIX shell, where `$user` is any other variable. */
const OWNER = /\$\{?(?:USER|LOGNAME|USERNAME)(?!\w)/;

/** What may follow a folder's name in a command. */
const END = String.raw`(?=[/"'\s;:&|)]|$)`;

const escaped = (text: string): string => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** `text` lower-cased, with `/` for every separator on Windows. */
const folded = (text: string, win: boolean): string =>
  (win ? text.replace(/\\+/g, "/") : text).toLowerCase();

/** Names whose mention is enough: the credential files, CodeDen's home and `wt/<project>` in it. */
function guardedNames(ctx: PathContext): string[] {
  const p = pathApi(ctx);
  const names = [...CODEDEN_CREDENTIAL_FILES, ...LOGIN_FILE_NAMES].map(
    (file) => file.split("/").pop() ?? file,
  );
  if (!ctx.codedenHome) return names;
  const home = p.resolve(ctx.codedenHome);
  const base = p.basename(home);
  // A home with an ordinary name (`home`) is named by its folder too.
  names.push(base.startsWith(".") ? base : p.join(p.basename(p.dirname(home)), base));
  const [folder, project, session] = p.relative(home, p.resolve(ctx.cwd)).split(/[\\/]+/);
  if (folder && folder !== ".." && project && session) names.push(p.join(folder, project));
  return names;
}

/**
 * True when `command` points at a place every level guards, so a path in it that is only known
 * when it runs may be one: read as written, and with its quotes and escapes taken out.
 */
export function namesGuardedPlace(command: string, ctx: PathContext): boolean {
  const win = isWin(ctx);
  const p = pathApi(ctx);
  const climbs = /\.\.(?:[\\/"'\s;|&)]|$)/.test(command);
  const roots = [ctx.cwd, ...(ctx.extraRoots ?? []), ...(ctx.sessionTemp ?? [])].filter(Boolean);
  const own = climbs ? [] : roots.map((dir) => folded(p.resolve(dir), win));
  const names = guardedNames(ctx).map((name) => folded(name, win));
  const given = homeOf(ctx);
  const home = given ? folded(p.resolve(given), win) : "";
  // The folder of every home (`/Users`), from which this one can be built; Git Bash's too.
  const above = given ? folded(p.dirname(p.resolve(given)), win).replace(/^[a-z]:/, "") : "";
  const all = new RegExp(`${win ? "" : String.raw`(?<![\w.})-])`}${escaped(above)}(?![\\w-])`);
  // `~/projects/x`: a first name that holds no sign-in.
  const ordinary = new RegExp(
    String.raw`(?:${home ? `${escaped(home)}|` : ""}${HOME_FORMS})["']?/(?!(?:${GUARDED_NAMES})(?![\w-]))(?:[\w-][\w.-]*|\.[\w-]+)${END}`,
    "g",
  );
  const points = (written: string): boolean => {
    if (OWNER.test(written)) return true;
    let text = folded(written, win);
    for (const dir of own) text = text.replace(new RegExp(escaped(dir) + END, "g"), "@own");
    if (names.some((name) => text.includes(name))) return true;
    if (!climbs) text = text.replace(ordinary, "@home");
    if (GUARDED.test(text) || (home && text.includes(home))) return true;
    return above.length > 1 && all.test(text);
  };
  return points(command) || points(command.replace(win ? /["'`^]/g : /["'\\]/g, ""));
}

/**
 * `ctx` for reading `commands`, one command line and any parsed forms of it: whether they point at
 * a guarded place, and whether they name a path outside the session's folders (`./named-outside`).
 * A shell that already stands outside those folders counts as pointing at a guarded place.
 */
export function withGuardedPlaces<C extends PathContext>(commands: readonly string[], ctx: C): C {
  const { dir } = ctx;
  const elsewhere =
    dir !== undefined && !isUnknownDir(dir) && !isWritable(dir, ctx) && !isTempRoot(dir, ctx);
  const namesGuarded =
    ctx.namesGuarded === true || elsewhere || commands.some((c) => namesGuardedPlace(c, ctx));
  const outside = commands.map((command) => outsideNamedIn(command, ctx));
  const namesOutside = () => ctx.namesOutside?.() === true || outside.some((named) => named());
  return { ...ctx, namesGuarded, namesOutside };
}

let everyLevel = false;

/**
 * Ask about every such change at every level, as upstream does, for the tests that check which
 * commands count as one. Nothing in the product calls this (`test/harden-run-time-paths.test.ts`
 * checks it); a test that turns it on turns it off after.
 */
export function askAboutRunTimePathsInTests(on: boolean): void {
  everyLevel = on;
}

/**
 * The verdict on a change to a place only known when the command runs: every level asks when the
 * command points at a guarded place, or when nobody looked (`ctx.namesGuarded` isn't set); else
 * only Auto asks.
 */
export function runTimeRisk(reason: string, ctx: PathContext): RiskAssessment {
  if (everyLevel || ctx.namesGuarded !== false) {
    return { risky: true, action: "outside_worktree", reason, always: true, runTime: true };
  }
  return { risky: true, action: "other", reason, runTime: true };
}
