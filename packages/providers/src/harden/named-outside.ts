import { isTempRoot, isWin, isWritable, type PathContext } from "../policy/paths";
import type { ShellDialect } from "../policy/shell-builder";
import { inSystemTemp } from "./system-temp";

/**
 * Whether a command names a path outside the session's folders (§11.2). This module is
 * CodeHarden's: a delete of a path only known when the command runs asks it (`./outside-verdict`).
 *
 * `rm -rf "$OUT"` says nothing about where it deletes. `find /opt -type f | while read f; do rm
 * "$f"; done`, `rm -rf "${X:-/opt/foo}"` and `sh -c 'rm -rf "$1"' _ /opt/foo` do, though no rule
 * follows the path to the delete. So the command's text is read for a path that starts at the root,
 * at the home or on a drive, or climbs out of the worktree, and Full asks when there is one, as
 * for any delete there.
 *
 * Not counted: the session's own folders and an ordinary place in the system temp folders,
 * `/dev`, a program run by its path, a web address, what `PATH` is set to, and the pattern a
 * `sed` or `awk` script starts with.
 */

const ADDRESS = /(?<![\w+.-])[a-z][\w+.-]{0,30}:\/\/[^\s"'`]*/gi;
const SEARCH_PATH =
  /(?:(?<![\w$])PATH=|\$[Ee][Nn][Vv]:[Pp][Aa][Tt][Hh]\s{0,8}\+?=\s{0,8})(?:"[^"]{0,4096}"|'[^']{0,4096}'|[^\s;&|]*)/g;
/** `sed -i '' '/x/d'`: the script of a `sed` or `awk` that starts with a pattern. */
const PATTERN_SCRIPT = /\b(sed|awk)\b[^"'|;&\n]{0,200}(?:''\s+)?(["'])\/[^"']{0,2000}\2/g;
/**
 * What a path starts with, where a word, or a value in one, may start: not after a variable, a
 * substitution or a quote that closes, which it goes on from (`"$OUT"/dist`, `${OUT%/}/dist`).
 */
const PATHS = new RegExp(
  String.raw`(?:^|(?<=[\s;|&(<>{,=@[]|:[-=+?]|(?:^|[\s;|&(<>{,=@[\\:"'${"`"}-])["'${"`"}]))` +
    String.raw`(?:\/|~(?=[\\/\s"')]|$)|\$HOME(?!\w)|\$\{HOME\}|\$\{?env:USERPROFILE\}?|%USERPROFILE%|[A-Za-z]:[\\/]|\\\\|(?:[\w.-]+[\\/])*\.\.(?=[\\/\s"');]|$))` +
    String.raw`[^\s"'${"`"};|&()<>{},]*`,
  "gi",
);
/** A program named by its path, where a command starts. */
const PROGRAM = /(?:^|[\\/])(?:s?bin|\.bin)[\\/][^\\/]+$/i;
const COMMAND_START =
  /(?:[;|&\n]\s*|(?<![=@\w])\(\s*|\{\s+|\b(?:then|do|else|xargs|exec|env|sudo|time)\s+)["']?$/;

type Context = PathContext & { shell?: ShellDialect };

function isOutside(path: string, ctx: Context): boolean {
  if (/^\/dev(?:\/|$)/.test(path) || /^\/{2,}$/.test(path)) return false;
  // A switch of cmd's (`rd /s /q`).
  if (isWin(ctx) && ctx.shell !== "posix" && /^\/[a-z?]$/i.test(path)) return false;
  return !isWritable(path, ctx) && !isTempRoot(path, ctx) && !inSystemTemp(path, ctx);
}

function names(text: string, ctx: Context, seen: Set<string>): boolean {
  for (const match of text.matchAll(PATHS)) {
    const [path] = match;
    const lead = text.slice(Math.max(0, match.index - 24), match.index);
    const next = text[match.index + path.length] ?? " ";
    // `/` alone is a folder only as a word of its own: `tr '/' '-'` names none.
    if (path === "/" && !(/(?:^|\s)$/.test(lead) && /[\s;|&)]/.test(next))) continue;
    const starts = match.index === 0 || COMMAND_START.test(lead);
    if (starts && PROGRAM.test(path)) continue;
    if (seen.has(path)) continue;
    seen.add(path);
    if (isOutside(path, ctx)) return true;
  }
  return false;
}

/** `PathContext.namesOutside` for `command`, read when it is first asked. */
export function outsideNamedIn(command: string, ctx: Context): () => boolean {
  let known: boolean | undefined;
  return () => {
    if (known !== undefined) return known;
    const text = command
      .replace(ADDRESS, " ")
      .replace(SEARCH_PATH, " ")
      .replace(PATTERN_SCRIPT, "$1");
    const seen = new Set<string>(["/"]);
    // As written, and with its quotes and escapes taken out (`/op""t`).
    const bare = text.replace(isWin(ctx) ? /["'`^]/g : /["'\\]/g, "");
    known = names(text, ctx, new Set()) || names(bare, ctx, seen);
    return known;
  };
}
