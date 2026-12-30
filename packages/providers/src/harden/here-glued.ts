import { isUnknownDir, type PathContext } from "../policy/paths";

/**
 * Where the shell is, glued to more of a name (§11.2, #235). This module is CodeHarden's:
 * upstream's `expand` (`../policy/paths`) and its variable filling (`../policy/variables`) call it
 * in one line each.
 *
 * The classifier reads where the shell is (`$PWD`, a variable set from `$(pwd)`) as `.`, which is
 * right before a separator or at the end (`$PWD/src` is `./src`). Glued to more of a name it is
 * not: `$PWD../x` is `<folder>../x`, a folder beside this one, and `$PWD-old` is `<folder>-old`,
 * while `.` with the same text after it (`.../x`, `.-old`) names something inside it. Since a name
 * of three or more dots counts as a name in the folder (`../policy/paths`), such a word would read as
 * inside. So where the shell is, glued to more of a name, stays `$PWD` (`hereFor`; a leading
 * `$(pwd)` glued so becomes `$PWD` too, `gluedSubstitution`), and `$PWD`, `$(pwd)` or `` `pwd` ``
 * at the start of a path, glued, is read as the folder's own path followed by the rest
 * (`gluedHere`): where the shell really goes.
 */

/** How where the shell is, glued to more of a name, is kept in a filled-in word. */
export const HERE = "$PWD";

/** Where the shell is at the start of a word: the variable, or a command substitution. */
const HERE_AT_START = /^(?:\$PWD(?!\w)|\$\{PWD\}|\$\(pwd\)|`pwd`)/;

/**
 * True when `rest`, the text right after where the shell is, starts a new name or ends it. A `:`
 * counts too: it separates a folder from what follows in a mount or a list (`docker run -v
 * "$PWD":/app`, `$PWD:$PATH`), and upstream read `$PWD:` as `.:`, inside the folder, already.
 */
const startsName = (rest: string): boolean => rest === "" || /^[\\/"':]/.test(rest);

/**
 * What stands for where the shell is when `rest` follows it in a word: `.` before a separator or
 * at the end, as before; `$PWD` when glued to more of a name, which `gluedHere` reads.
 */
export function hereFor(rest: string): string {
  return startsName(rest) ? "." : HERE;
}

/**
 * `word` with a leading `$(pwd)` or `` `pwd` `` that is glued to more of a name written as `$PWD`,
 * so the checks that read a word as a path (which skip a word holding a substitution) read it.
 */
export function gluedSubstitution(word: string): string {
  const here = /^(?:\$\(pwd\)|`pwd`)/.exec(word);
  if (!here) return word;
  const rest = word.slice(here[0].length);
  return startsName(rest) ? word : HERE + rest;
}

/**
 * `value` (its quotes taken off) with where the shell is at its start read as the folder's own
 * path, when it is glued to more of a name (`$PWD../x`, `$(pwd)-old`) and the folder is known: not
 * after a `cd` to an unknown folder, nor on a PowerShell drive that isn't the file system.
 * Otherwise `value` as it is.
 */
export function gluedHere(value: string, ctx: PathContext): string {
  const here = HERE_AT_START.exec(value);
  if (!here) return value;
  const rest = value.slice(here[0].length);
  const base = ctx.dir ?? ctx.cwd;
  if (startsName(rest) || isUnknownDir(base) || ctx.psDrive) return value;
  return base + rest;
}
