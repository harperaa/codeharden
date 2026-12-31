import { gluedSubstitution, hereFor } from "../harden/here-glued";
import { hardenWithoutNameParts } from "../harden/name-parts";
import { runTimeRisk } from "../harden/run-time-paths";
import type { RiskAssessment } from "./assessment";
import { binName, CD, unwrap } from "./command-words";
import { namesCurrentFolder } from "./current-folder";
import { hereLength, isWin, type PathContext } from "./paths";
import type { SimpleCommand } from "./shell";

/**
 * Variables a command line sets and then uses (§11.2). `x=/other; rm -rf $x` deletes `/other`, so
 * a plain value assigned earlier on the command line is filled in where a later command expands it
 * (`resolveVariables`), and every rule then reads the path. A variable set more than once may hold
 * any of its values (a branch may or may not run), so the command is judged with each; one set
 * from something only known when the command runs (`x=$1`, `read x`, `x=$(…)`) stays as written.
 *
 * A write or delete target that still holds a variable or a parameter afterwards (`rm -rf "$1"`,
 * `> $out`) names a path only known when the command runs: it counts as outside the worktree
 * (`unresolvedTarget`), like a folder a `cd $X` lands in. Reads are left alone.
 */

/** A variable's values: each plain value it may hold, or null when one is only known at run time. */
type Table = Map<string, readonly string[] | null>;

/** More values than this for one variable are not followed. */
const MAX_VALUES = 8;

/** `$x`, `${x}`; not `$env:X` or a longer name. */
const REFERENCE = /\$\{([A-Za-z_]\w*)\}|\$([A-Za-z_]\w*)(?![\w:])/g;
/** `${TMPDIR:-/tmp}`: the temp folder either way. */
const TEMP_DEFAULT = /\$\{(?:TMPDIR|TEMP|TMP):?-[^{}]*\}/g;
const ASSIGNMENT = /^([A-Za-z_]\w*)=(.*)$/s;
/** Builtins that declare variables: `export x=1`, `local x=1`. */
const DECLARES = new Set(["export", "local", "declare", "typeset", "readonly"]);
/** A word that sets a variable some other way: `read x`, `printf -v x`, `x+=y`, `x[0]=y`. */
const MENTION = /^([A-Za-z_]\w*)(\+=.*|\[.*)?$/s;
/** One PowerShell variable assigned with `=`: `$x = `, `[string]$script:x = `. */
const PS_TARGET = /^\s*(?:\[[^\]]*\]\s*)*\$(?:\w+:)?(\w+)\s*=\s*$/;
/** A whole substitution: `$(…)` or backticks. */
const SUBSTITUTION = /^(?:\$\(.*\)|`.*`)$/s;
/** `$(pwd)` or `` `pwd` `` at the start of a value, followed by its end or a `/`. */
const HERE = /^(?:\$\(\s*pwd\s*\)|`\s*pwd\s*`)(?=$|\/)/;

/**
 * `list` with the variables it assigns filled in where later commands expand them, also inside
 * its substitutions and blocks. A command that uses a variable with several values is repeated,
 * once for each, unless it stands in a pipe (its place there matters).
 */
export function resolveVariables(list: SimpleCommand[], table: Table = new Map()): SimpleCommand[] {
  const out: SimpleCommand[] = [];
  for (const [i, cmd] of list.entries()) {
    const piped = cmd.piped === true || list[i + 1]?.piped === true;
    const copies = filled(cmd, table, piped);
    for (const copy of copies) {
      copy.nested = copy.nested.map((inner) => resolveVariables(inner, new Map(table)));
      if (copy.blocks) copy.blocks = copy.blocks.map((inner) => resolveVariables(inner, table));
      if (table.size > 0) copy.scope = new Map(table);
      out.push(copy);
    }
    if (copies.length > 1) how.seen.spread = true;
    // Every value a command was repeated for may be the one assigned (`y=$x/hosts` after two
    // `x=`), in the reading that follows them all.
    for (const copy of how.every && copies.length > 1 ? copies : [copies[0] ?? cmd]) {
      assign(copy, table);
    }
  }
  return out;
}

/**
 * How one reading treats the variables the path rules know themselves (`ambient`): `HOME`,
 * `TMPDIR` and the like, whose value where the command runs the rules read as the real home, the
 * temp folder, the shell's folder.
 *
 * - As written above (neither flag): an assignment on the command line replaces that value.
 * - `keepAmbient`: an assignment to one of them is not followed, so every later use is read with
 *   the value it has outside the command line. The assignment may never run (`false && HOME=.`,
 *   a branch, a pipe) or not take (PowerShell's `$HOME` is read-only).
 * - `every`: each value a repeated command assigns is kept, and one of these variables set in a
 *   way that isn't a plain value (`read`, `unset`, `+=`, a substitution) leaves a write or delete
 *   through it a path only known when the command runs.
 * - `keepHere`: where the shell is (`$PWD`, `x=$(pwd)`) stays as written for `./paths` to fill in
 *   where it is used (`./current-folder`, #665), which knows when the command line may change what
 *   `pwd` prints. The other readings write it as `.`, so every rule that reads a word as a path
 *   sees where `"$x/../y"` leads.
 *
 * The extra readings are judged beside the first, and the most severe verdict counts
 * (`./shell-readings`), so they only ever add a question. `seen` says whether the first reading
 * met what they are for.
 */
interface Variant {
  keepAmbient?: true;
  every?: true;
  keepHere?: true;
  seen: { ambient: boolean; spread: boolean; here: boolean };
}
/** The reading being made: `resolveVariables` and what it calls run to the end before another. */
let how: Variant = { seen: { ambient: false, spread: false, here: false } };

/**
 * The readings of one parsed command line by how its variables are followed: as written, and,
 * when it sets a variable the path rules know or repeats a command for several values, the
 * readings that keep the other possibilities (`Variant`). `parse` gives a fresh list each time.
 */
export function variableReadings(
  parse: () => SimpleCommand[],
  scope?: ReadonlyMap<string, readonly string[] | null>,
): SimpleCommand[][] {
  const seen = { ambient: false, spread: false, here: false };
  const read = (variant: Omit<Variant, "seen">): SimpleCommand[] => {
    const before = how;
    how = { ...variant, seen };
    try {
      return resolveVariables(parse(), new Map(scope));
    } finally {
      how = before;
    }
  };
  const readings = [read({})];
  if (seen.ambient) readings.push(read({ keepAmbient: true }));
  if (seen.ambient || seen.spread) readings.push(read({ every: true }));
  if (seen.here) readings.push(read({ keepHere: true }));
  return readings;
}

/** A command with the words that hold a variable the path rules know but that was set unknowably. */
type Marked = SimpleCommand & { unsure?: Set<string> };

/** `cmd` with the known variables in its expanding words filled in: one copy for each value. */
function filled(cmd: SimpleCommand, table: Table, piped: boolean): SimpleCommand[] {
  if (!cmd.vars?.size) return [cmd];
  const several = new Set<string>();
  for (const word of cmd.vars) {
    for (const match of word.matchAll(REFERENCE)) {
      const name = keyOf((match[1] ?? match[2]) as string, table);
      if (name !== undefined && (table.get(name)?.length ?? 0) > 1) several.add(name);
    }
  }
  const one = (name: string): string | undefined => {
    const values = table.get(name);
    return values?.length === 1 ? values[0] : undefined;
  };
  const [spread] = several;
  if (several.size !== 1 || piped || spread === undefined) return [substitute(cmd, table, one)];
  return (table.get(spread) ?? []).map((value) =>
    substitute(cmd, table, (name) => (name === spread ? value : one(name))),
  );
}

/** The table's name for a variable as written: as it is, or PowerShell's, in any case. */
function keyOf(written: string, table: Table): string | undefined {
  if (table.has(written)) return written;
  const ps = `ps:${written.toLowerCase()}`;
  return table.has(ps) ? ps : undefined;
}

function substitute(
  cmd: SimpleCommand,
  table: Table,
  value: (name: string) => string | undefined,
): SimpleCommand {
  const vars = new Set<string>();
  const quoted = new Set(cmd.quoted);
  const unsure = new Set<string>();
  const moves = CD.has(binName(unwrap(cmd.words).tokens[0]));
  const fill = (word: string): string => {
    if (!cmd.vars?.has(word)) return word;
    let maybe = false;
    const glued = how.keepHere ? word : gluedSubstitution(word);
    const text = glued.replace(TEMP_DEFAULT, "$TMPDIR").replace(REFERENCE, (ref, ...args) => {
      const [braced, bare, at, whole] = args as [
        string | undefined,
        string | undefined,
        number,
        string,
      ];
      const written = (braced ?? bare) as string;
      const name = keyOf(written, table);
      // CodeHarden: where the shell is, glued to more of a name, is not `.` (`./here-glued`).
      const rest = whole.slice(at + ref.length);
      // `$PWD` is where the shell is, unless the command line set it.
      if (name === undefined) {
        if (written !== "PWD") return ref;
        how.seen.here = true;
        return how.keepHere ? ref : hereFor(rest);
      }
      const known = value(name);
      if (known !== undefined || !how.every || !ambient(name) || table.get(name) !== null) {
        return known === "." ? hereFor(rest) : (known ?? ref);
      }
      // Set in a way that isn't a plain value: a folder to move to is not known, and a path
      // through it is marked (`unresolvedTarget`), while a read keeps the usual reading.
      if (moves) return EITHER;
      maybe = true;
      return ref;
    });
    if (maybe) unsure.add(text);
    if (text.includes("$") || text.includes("`")) vars.add(text);
    if (cmd.quoted?.has(word)) quoted.add(text);
    return text;
  };
  // An unquoted `$x` alone is split into words: `x='rm -rf /other'; $x`, `o='-rf /other'; rm $o`.
  const split = (word: string): string[] => {
    const text = fill(word);
    const whole = text !== word && WHOLE.test(word) && !cmd.quoted?.has(word);
    return whole && /\s/.test(text.trim()) ? text.trim().split(/\s+/) : [text];
  };
  const words = cmd.words.flatMap(split);
  const out: Marked = { ...cmd, words, writes: cmd.writes.map(fill), vars, quoted };
  if (unsure.size > 0) out.unsure = unsure;
  return cmd.input ? { ...out, input: cmd.input.map(fill) } : out;
}

/** A word that is one variable and nothing else. */
const WHOLE = /^\$(?:\{[A-Za-z_]\w*\}|[A-Za-z_]\w*)$/;

/** Note what `cmd` assigns, or sets some other way, in `table`. */
function assign(cmd: SimpleCommand, table: Table): void {
  if (cmd.assignedTo !== undefined) {
    // PowerShell: `$x = 'C:\other'`. Anything else on either side is only known when it runs.
    const value = PS_TARGET.test(cmd.assignedTo) ? psValue(cmd) : undefined;
    for (const match of cmd.assignedTo.matchAll(/\$(?:\w+:)?(\w+)/g)) {
      set(table, `ps:${(match[1] as string).toLowerCase()}`, value === undefined ? null : [value]);
    }
    return;
  }
  // Past keywords and a function's header: `then x=/other`, `f() { x=/other`.
  const { tokens: words, assigns } = unwrap(cmd.words);
  const head = words[0] ?? "";
  if (head === "for" && words[2] === "in" && /^[A-Za-z_]\w*$/.test(words[1] ?? "")) {
    const items = words.slice(3);
    const plain = items.length > 0 && items.every((item) => isPlain(cmd, item));
    set(table, words[1] as string, plain ? items : null);
    return;
  }
  const declares = DECLARES.has(head);
  const given = declares ? words.slice(1).filter((w) => !w.startsWith("-")) : assigns;
  if (declares || (words.length === 0 && given.length > 0)) {
    for (const word of given) {
      const match = ASSIGNMENT.exec(word);
      if (match) set(table, match[1] as string, assigned(cmd, word, match[2] as string, given));
      else if (head === "local" || head === "declare" || head === "typeset") set(table, word, null);
    }
    return;
  }
  for (const [k, word] of words.entries()) {
    const mention = MENTION.exec(word);
    const name = mention?.[1];
    if (name !== undefined && table.has(name) && (k > 0 || mention?.[2])) table.set(name, null);
    // One the path rules know, set by a builtin or added to: `read TMPDIR`, `unset TMPDIR`,
    // `printf -v TMPDIR`, `TMPDIR+=/..`.
    else if (name !== undefined && ambient(name) && (mention?.[2] || (k > 0 && SETS.has(head)))) {
      how.seen.ambient = true;
      if (how.every) table.set(name, null);
    }
  }
}

/** The plain values an assignment gives, or null when its value is only known when it runs. */
function assigned(
  cmd: SimpleCommand,
  word: string,
  value: string,
  given: string[],
): string[] | null {
  if (isPlain(cmd, word)) return [value];
  // `here=$(pwd)`, `d=$(pwd)/dist`: a path from where the shell is, as written (`keepHere`).
  const named = HERE.exec(value)?.[0].length ?? 0;
  if (named > 0) {
    how.seen.here = true;
    const rest = value.slice(named);
    if (how.keepHere && !holdsVariable(rest) && !holdsSubstitution(rest)) return [value];
  }
  // The same as `.` (CodeHarden: glued, `./here-glued`).
  const here = value.replace(/\$\(pwd\)|`pwd`/g, (form: string, at: number, all: string) =>
    hereFor(all.slice(at + form.length)),
  );
  const others = value.replace(/\$\(pwd\)|`pwd`/g, "");
  if (others !== value && !holdsVariable(others) && !holdsSubstitution(others)) return [here];
  // `tmp=$(mktemp -d)`: a new folder in temp. `here=$(pwd)`: where the shell is.
  const [inner] = cmd.nested;
  const ran = inner?.length === 1 ? unwrap((inner[0] as SimpleCommand).words).tokens : [];
  if (given.length !== 1 || cmd.nested.length !== 1 || !SUBSTITUTION.test(value)) return null;
  if (binName(ran[0]) === "pwd" && ran.length === 1) return ["."];
  if (binName(ran[0]) !== "mktemp") return null;
  const args = ran.slice(1);
  if (args.some((a) => /^(-p|--tmpdir)/.test(a))) return null;
  const template = args.find((a) => !a.startsWith("-"));
  return [template !== undefined && !args.includes("-t") ? template : "$TMPDIR/mktemp"];
}

/**
 * The value a PowerShell assignment gives: its one plain word (`$x = 'C:\other'`), or the path
 * `Join-Path` makes of two (`$f = Join-Path $env:TEMP 'msg.txt'`).
 */
function psValue(cmd: SimpleCommand): string | undefined {
  const [first = "", ...rest] = cmd.words;
  if (rest.length === 0) {
    // A bare word is a command PowerShell runs (`$x = Get-Location`), not a value.
    const quoted = [...(cmd.quoted ?? [])].some((word) => word.endsWith(first));
    const text = quoted && isPlain(cmd, first);
    return text ? first : PS_TEMP_FILE.test(first) ? "$env:TEMP\\tmp" : undefined;
  }
  const [parent, child] = rest.map((word) =>
    PS_TEMP_FOLDER.test(word) ? "$env:TEMP" : isPlain(cmd, word) ? word : undefined,
  );
  const joins = rest.length === 2 && first.toLowerCase() === "join-path";
  if (!joins || !parent || !child || parent.startsWith("-") || child.startsWith("-")) {
    return undefined;
  }
  return `${parent.replace(/[\\/]+$/, "")}\\${child}`;
}

/** PowerShell's new temp file: `New-TemporaryFile`, `[IO.Path]::GetTempFileName()`. */
const PS_TEMP_FILE = /^(?:New-TemporaryFile|\[(?:System\.)?IO\.Path\]::GetTempFileName\(\))$/i;
/** PowerShell's temp folder: `[IO.Path]::GetTempPath()`, in parentheses or not. */
const PS_TEMP_FOLDER = /^\(?\[(?:System\.)?IO\.Path\]::GetTempPath\(\)\)?$/i;

/**
 * True when `word` is a value known as written: no substitution in `cmd`, and no variable but
 * the ones the path rules know (`$TMPDIR/x`, `$env:TEMP\x`).
 */
const isPlain = (cmd: SimpleCommand, word: string): boolean =>
  (cmd.nested.length === 0 || !/[(`]/.test(word)) &&
  !word.includes("`") &&
  !(cmd.vars?.has(word) && holdsVariable(word));

/**
 * True for a variable whose value the path rules know themselves (`KNOWN` below, `./paths`), by
 * its name in the table: the home, temp and current folders, and PowerShell's `$HOME` and `$PWD`.
 */
const ambient = (name: string): boolean => AMBIENT.has(name);
const AMBIENT = new Set([
  "HOME",
  "PWD",
  "TMPDIR",
  "TEMP",
  "TMP",
  "CODEDEN_HOME",
  "ps:home",
  "ps:pwd",
]);
/** Builtins that set a variable they are handed by name. */
const SETS = new Set(["read", "unset", "printf", "mapfile", "readarray", "getopts"]);
/**
 * Stands for such a variable in a `cd` when it was set in a way that isn't a plain value: a
 * variable no rule knows, so the folder the `cd` lands in is one only known when it runs.
 */
const EITHER = "$__set_at_run_time";

/**
 * Give `name` its `values`. A second assignment adds to the first, since either may be the one
 * that ran; a value only known at run time (null) stays.
 */
function set(table: Table, name: string, values: string[] | null): void {
  if (ambient(name)) {
    how.seen.ambient = true;
    if (how.keepAmbient) return;
  }
  const before = table.get(name);
  if (values === null || before === null) return void table.set(name, null);
  const all = [...new Set([...(before ?? []), ...values])];
  table.set(name, all.length > MAX_VALUES ? null : all);
}

/**
 * Where a name of where the shell is (`$PWD`, `$(pwd)`) may end: the end, a separator, a quote,
 * a space or the shell's punctuation. Followed by anything else (`$PWD../x`), it is part of another
 * name, only known when the command runs.
 */
const ENDS = String.raw`(?=$|[\\/"'\s;&|)])`;

/**
 * Variables whose value the path rules know (`./paths`), or that name where the shell is or what
 * a pipe hands a block (`$_`): not a path built when the command runs. PowerShell's own values
 * (`$_`, `$PSItem`, with properties, `$null`, `$true`, `$false`) only as a whole word
 * (`Remove-Item $_`, `> $null`): `./paths` puts no folder in their place, and a POSIX shell (or
 * PowerShell, for `$null`) expands them to nothing, so `"$null/home/me/x"` is `/home/me/x`.
 */
const KNOWN = [
  /\$(?:HOME|\{HOME\})(?!\w)/gi,
  /\$(?:env:(?:USERPROFILE|TEMP|TMP|CODEDEN_HOME)|\{env:(?:USERPROFILE|TEMP|TMP|CODEDEN_HOME)\})(?!\w)/gi,
  /\$(?:TMPDIR|TEMP|TMP|CODEDEN_HOME|\{(?:TMPDIR|TEMP|TMP|CODEDEN_HOME)\})(?!\w)/g,
  new RegExp(String.raw`\$(?:PWD|\{PWD\})${ENDS}`, "gi"),
  /(?<![^\s"'=(,;|{])\$(?:(?:_|PSItem)(?:\.\w+)*|null|true|false)(?=$|[\s"'),;|}])/gi,
  /%(?:USERPROFILE|TEMP|TMP|CODEDEN_HOME|CD)%/gi,
];
/** A variable or a parameter: `$x`, `${x…}`, `$1`, `$@`, `$*`. */
const VARIABLE = /\$(?:[A-Za-z_]\w*|\{[^}]|[0-9@*])/;
/** cmd's `%NAME%`. */
const CMD_VARIABLE = /%[A-Za-z_]\w*%/;

const withoutKnown = (text: string): string =>
  KNOWN.reduce((rest, known) => rest.replace(known, ""), text);

/** True when `text` holds a variable or a parameter whose value the path rules don't know. */
export const holdsVariable = (text: string): boolean => VARIABLE.test(withoutKnown(text));

/**
 * Substitutions whose output stays where the path already points: the folder the shell is in, the
 * repository's top folder or a new temp file, ending there (`ENDS`), or a part of a name
 * (`log-$(date +%F).txt`).
 */
const KNOWN_OUTPUT = new RegExp(
  String.raw`(?:\$\((?:pwd|Get-Location|git rev-parse --show-toplevel|mktemp(?: -d)?(?: ([\w.-]+))?|\$(?:PWD(?:\.Path)?|env:TE?MP))\)|${"`"}pwd${"`"})${ENDS}|\$\((?:date(?: [^()${"`"}$]*)?|basename [^()${"`"}$]*|\$(?:_|PSItem)(?:\.\w+)*)\)`,
  "gi",
);

/** True when `text` holds a substitution whose output isn't known: `$(cat list)`, backticks. */
export const holdsSubstitution = (text: string): boolean =>
  /\$\(|`/.test(
    // `mktemp`'s one argument is matched as a plain word and looked at here: a template holds
    // `XXX`. Any other word leaves the substitution in, as one whose output isn't known.
    text.replace(KNOWN_OUTPUT, (all, template?: string) =>
      template === undefined || /X{3}/i.test(template) ? "" : all,
    ),
  );

/**
 * True when `target`, a path `cmd` writes or deletes, still holds a variable, a parameter or a
 * substitution the shell fills in when the command runs: where it points is only known then. A
 * name of where the shell is at its start (`$(pwd)/dist`) is known only where `./paths` can put
 * that folder in its place (`hereLength`): not `$pwd` in a POSIX shell, `$PWD../x`, or `$(pwd)`
 * once the command line redefines `pwd`.
 */
export function unresolvedTarget(cmd: SimpleCommand, target: string, ctx: PathContext): boolean {
  const here = hereLength(target, ctx);
  if (isWin(ctx) && CMD_VARIABLE.test(withoutKnown(target.slice(here)))) return true;
  for (const word of (cmd as Marked).unsure ?? []) {
    if (word.includes(target) || target.includes(word)) return true;
  }
  // A part that gives one name is never at the start, where `here` is.
  const known = hardenWithoutNameParts(target, ctx).slice(here);
  const built =
    (here === 0 && namesCurrentFolder(target)) || holdsVariable(known) || holdsSubstitution(known);
  if (!built || !cmd.vars) return false;
  for (const word of cmd.vars) if (word.includes(target) || target.includes(word)) return true;
  return false;
}

/** Why an unresolved target asks. */
export const UNRESOLVED = "a path only known when the command runs";

/**
 * A change to a place only known when the command runs. Upstream asks at every level, since it could
 * be CodeDen's home or an agent CLI's login (#695). CodeHarden: every level asks when the command
 * points at one of those, and only Auto otherwise (`../harden/run-time-paths`).
 */
export function unresolvedRisk(reason: string, ctx: PathContext): RiskAssessment {
  return runTimeRisk(reason, ctx);
}
