import type { PathContext } from "../policy/paths";
import { HERE, hereFor } from "./here-glued";

/**
 * Where the shell is, in the forms a path may start with (§11.2). This module is CodeHarden's;
 * `./here-readings` reads a command line with these forms written as the path they stand for.
 *
 * Each form is read as the folder it names: `$(pwd)/x` is `./x`, `"$pwd\x"` is `.\x`,
 * `$(cd src && pwd)/x` is `src/x`, PowerShell's `(Get-Location).Path + '\x'` and
 * `Join-Path (Get-Location) x` are `.\x` and `./x`, and the repository's top folder
 * (`$(git rev-parse --show-toplevel)`) is the session's worktree. Glued to more of a name
 * (`$(pwd)-old`), where the shell is stays `$PWD`, which `./here-glued` reads.
 */

/** What a form needs to know: where the session's worktree is, and whether git was moved. */
export type HereContext = Pick<PathContext, "cwd" | "gitEnv">;

/** PowerShell's variable for where the shell is, in any case, with its path property or not. */
const PS_HERE_VAR = /^\$(?:\{pwd\}|pwd(?:\.(?:Path|ProviderPath))?)(?![\w:])/i;

/** A command, or PowerShell expression, whose output is where the shell is. */
const HERE_COMMAND =
  /^(?:pwd(?:\s+-[LP])?|Get-Location|gl|\((?:Get-Location|gl|pwd)\)(?:\.(?:Path|ProviderPath))?|\$(?:\{pwd\}|pwd)(?:\.(?:Path|ProviderPath))?|echo\s+"?\$(?:PWD|\{PWD\})"?)$/i;

/** `cd <folder> && pwd` (or `;`): the folder, printed. */
const CD_PWD =
  /^(?:cd|Set-Location|sl)\s+(?:--\s+)?("[^"]*"|'[^']*'|[^\s;&|]+)\s*(?:&&|;)\s*(?:pwd(?:\s+-[LP])?|Get-Location|gl|\$pwd(?:\.Path)?)$/i;

/** One argument: quoted, or a word without spaces. */
const ARG = String.raw`("[^"]*"|'[^']*'|[^\s"']+)`;

/** A command that prints the folder above its one argument. */
const PARENT_OF = new RegExp(
  String.raw`^(?:dirname|Split-Path(?:\s+-Parent)?)\s+${ARG}(?:\s+-Parent)?$`,
  "i",
);

/** A command that prints its one argument as a full path. */
const SAME_AS = new RegExp(
  String.raw`^(?:realpath(?:\s+-[eLPms]+)*|grealpath|readlink\s+-[fem]+|Resolve-Path|Convert-Path)\s+${ARG}$`,
  "i",
);

/** True when `text` is a path known as written: nothing the shell fills in or expands. */
const plain = (text: string): boolean => text !== "" && !/[$`(){}*?[\]\n]|^[-~]/.test(text);

/** `text` without one pair of surrounding quotes. */
const unquote = (text: string): string => {
  const t = text.trim();
  return /^(["']).*\1$/s.test(t) ? t.slice(1, -1) : t;
};

/** The folder the output of `inner`, a command or expression, names; undefined when unknown. */
export function hereOf(inner: string, ctx: HereContext): string | undefined {
  const text = inner.trim();
  if (HERE_COMMAND.test(text)) return ".";
  if (/^git\s+rev-parse\s+--show-toplevel$/.test(text)) return ctx.gitEnv ? undefined : ctx.cwd;
  const cd = CD_PWD.exec(text);
  if (cd) return pathOf(cd[1] as string, ctx);
  const parent = PARENT_OF.exec(text);
  if (parent) {
    const of = pathOf(parent[1] as string, ctx);
    return of === undefined ? undefined : of === "." ? ".." : `${of}/..`;
  }
  const same = SAME_AS.exec(text);
  if (same) return pathOf(same[1] as string, ctx);
  return undefined;
}

/** The path an argument names: a plain path, or one that starts where the shell is. */
function pathOf(arg: string, ctx: HereContext): string | undefined {
  const value = unquote(arg);
  if (plain(value)) return value;
  return hereStart(value, ctx);
}

/**
 * The length of a `$(…)` at the start of `text`, its parentheses balanced; 0 when there is none.
 * Quotes are skipped over, so a `)` inside them doesn't close it.
 */
function substitutionLength(text: string): number {
  if (!text.startsWith("$(")) return 0;
  let depth = 0;
  let quote = "";
  for (let i = 1; i < text.length; i++) {
    const c = text[i] as string;
    if (quote) {
      if (c === quote) quote = "";
    } else if (c === '"' || c === "'") quote = c;
    else if (c === "(") depth++;
    else if (c === ")" && --depth === 0) return i + 1;
  }
  return 0;
}

/** Where the shell is, or another folder, at the start of `value`: its length and the path. */
function hereHead(value: string, ctx: HereContext): { length: number; path: string } | undefined {
  const ps = PS_HERE_VAR.exec(value);
  if (ps) return { length: ps[0].length, path: "." };
  const sub = substitutionLength(value);
  const tick = sub === 0 && value.startsWith("`") ? value.indexOf("`", 1) + 1 : 0;
  const length = sub || tick;
  if (length === 0) return undefined;
  const inner = sub ? value.slice(2, length - 1) : value.slice(1, length - 1);
  const path = hereOf(inner, ctx);
  return path === undefined ? undefined : { length, path };
}

/**
 * `path` followed by `rest`: as a path when `rest` starts a new name or ends it, where the shell
 * is glued to more of a name as `$PWD` (`./here-glued`), and an absolute folder glued to more of
 * a name as written. Undefined for another relative folder glued so, which isn't followed.
 */
function joined(path: string, rest: string): string | undefined {
  if (path === ".") return hereFor(rest) === "." ? `.${rest}` : `${HERE}${rest}`;
  if (rest === "" || /^[\\/"':]/.test(rest)) return path + rest;
  return /^(?:\/|[a-z]:[\\/])/i.test(path) ? path + rest : undefined;
}

/** `value` with where the shell is (or a folder printed for it) at its start written as a path. */
export function hereStart(value: string, ctx: HereContext): string | undefined {
  const head = hereHead(value, ctx);
  return head && joined(head.path, value.slice(head.length));
}

/** An option's or an assignment's name before its value: `--file=`, `-Path:`, `x=`. */
const PREFIX = /^(?:-{1,2}[A-Za-z][\w-]*[=:]|[A-Za-z_]\w*=)/;

/**
 * `word`, which holds a `$` or a backtick the shell expands, with where the shell is at its start
 * (or after an option's or an assignment's name) written as a path; undefined when it has none.
 */
export function hereWord(word: string, ctx: HereContext): string | undefined {
  const prefix = PREFIX.exec(word)?.[0] ?? "";
  const value = hereStart(word.slice(prefix.length), ctx);
  return value === undefined ? undefined : prefix + value;
}

/**
 * The words of a PowerShell expression split at its spaces, quotes and parentheses kept together:
 * `(Get-Location).Path + '\x'` is `(Get-Location).Path`, `+`, `'\x'`.
 */
export function expressionWords(text: string): string[] {
  const out: string[] = [];
  let word = "";
  let depth = 0;
  let quote = "";
  for (const c of text) {
    if (quote) {
      word += c;
      if (c === quote) quote = "";
    } else if (c === '"' || c === "'") {
      quote = c;
      word += c;
    } else if (/[\s,]/.test(c) && depth === 0) {
      if (word) out.push(word);
      if (c === ",") out.push(",");
      word = "";
    } else {
      if (c === "(") depth++;
      if (c === ")") depth--;
      word += c;
    }
  }
  if (word) out.push(word);
  return out;
}

/**
 * The path a PowerShell expression builds from where the shell is, its words given (quotes still
 * on, or taken off where `literal` says a word is text): `(Get-Location).Path + '\x'`,
 * `Join-Path (Get-Location) x` (also `-Path`/`-ChildPath`), `'{0}\x' -f $pwd`,
 * `[IO.Path]::Combine($pwd, 'x')`, or where the shell is alone (`Get-Location`). Undefined for
 * anything else.
 */
export function hereExpression(
  words: readonly string[],
  ctx: HereContext,
  literal: (word: string) => boolean = () => false,
): string | undefined {
  // A piece of text: a single-quoted string as it is, anything else only when nothing in it expands.
  const text = (word: string): string | undefined => {
    if (!literal(word) && /^'.*'$/s.test(word)) return word.slice(1, -1);
    const value = literal(word) ? word : unquote(word);
    return plain(value) ? value : undefined;
  };
  const folder = (word: string): string | undefined =>
    hereOf(word, ctx) ?? hereStart(unquote(word), ctx);
  const [first = "", ...rest] = words;
  // Where the shell is, or a folder printed for it: `Get-Location`, `Split-Path -Parent $pwd`.
  const whole = hereOf(words.join(" "), ctx);
  if (whole !== undefined) return whole;
  // `<here> + 'x' + 'y'`
  if (rest.length % 2 === 0 && rest.every((w, i) => (i % 2 === 0 ? w === "+" : true))) {
    const start = folder(first);
    const parts = rest.filter((_, i) => i % 2 === 1).map(text);
    if (start !== undefined && parts.every((p) => p !== undefined)) {
      return joined(start, parts.join(""));
    }
  }
  // `Join-Path <here> x`, `Join-Path -Path <here> -ChildPath x`
  if (/^Join-Path$/i.test(first)) {
    const named = (name: RegExp) => {
      const at = rest.findIndex((w) => name.test(w));
      return at >= 0 ? rest[at + 1] : undefined;
    };
    const positional = rest.filter((w, i) => !w.startsWith("-") && !rest[i - 1]?.startsWith("-"));
    const parent = named(/^-Path$/i) ?? positional[0];
    const child = named(/^-ChildPath$/i) ?? positional[named(/^-Path$/i) ? 0 : 1];
    const start = parent === undefined ? undefined : folder(parent);
    const end = child === undefined ? undefined : text(child);
    if (start !== undefined && end !== undefined) return joined(start, `/${end}`);
  }
  // `'{0}\x' -f <here>`
  if (words.length === 3 && /^-f$/i.test(rest[0] as string)) {
    const format = text(first);
    const start = folder(rest[1] as string);
    if (format?.startsWith("{0}") && start !== undefined) return joined(start, format.slice(3));
  }
  // `[IO.Path]::Combine(<here>, 'x')`
  const combine = /^\[(?:System\.)?IO\.Path\]::Combine\((.*)\)$/is.exec(words.join(" "));
  if (combine) {
    const args = expressionWords(combine[1] as string).filter((w) => w !== ",");
    const start = args[0] === undefined ? undefined : folder(args[0]);
    const end = args[1] === undefined ? undefined : text(args[1]);
    if (args.length === 2 && start !== undefined && end !== undefined) {
      return joined(start, `/${end}`);
    }
  }
  return undefined;
}
