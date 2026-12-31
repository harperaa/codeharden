import { isStream } from "./streams";

/**
 * The files `sed -i` edits (§11.2). This module is CodeHarden's: `../policy/write-tools` asks it in
 * one line.
 *
 * `sed`'s first word that is no option is its script, unless `-e` or `-f` gives one. BSD's `sed`
 * (macOS) takes the backup suffix as a word of its own after `-i`, empty for none: in `sed -i ''
 * '/x/s/a/b/' f` the script is the second such word. Taking the empty word for the script made the
 * script a file to write, and one that starts with an address (`/x/`) a path at the root. A suffix
 * such as `.bak` is told from a script the same way: no script starts with a dot or `~`.
 *
 * A script can write files itself (`w`, `W` and the `w` flag of `s`): one it names from the root,
 * the home or a folder above is a file it writes too.
 */

/** `-e`, `-f` (also at the end of a cluster, `-ne`, but not after an `i`) and the like, before a word. */
const TAKES_WORD = /^(?:-[a-hj-zA-HJ-Z]*[efl]|--expression|--file|--line-length)$/;
/** An option that gives the script, in the same word or the next. */
const GIVES_SCRIPT = /^(?:-[a-hj-zA-HJ-Z]*[ef]|--expression|--file)/;
/** `-i` or `-I` with no suffix in its own word. */
const BARE_IN_PLACE = /^-[a-zA-Z]*[iI]$/;
/** `-n`, also in a cluster (`-ni`, but not after the `i`), and its long forms. */
const QUIET = /^(?:-[a-hj-zA-HJ-Z]*n|--quiet$|--silent$)/;
/** BSD's backup suffix in a word of its own: empty, or one no script can be (`.bak`, `~`). */
const SUFFIX = /^(?:|\.[\w.-]+|~)$/;
/** Where a script names a file to write: `w` as a command or a flag, then a path. */
const SCRIPT_WRITES = /(?:^|[\s;{}/|#,!$\dgpIiMm])[wW][ \t]+((?:\/|~|\.\.)[^\n;}]*)/g;

/** True when `sed`'s words edit files in place (`-i.bak`, `-ni`, `--in-place`, BSD's `-I`). */
export const sedEditsInPlace = (args: readonly string[]): boolean =>
  args.some((a) => /^--in-place(?:=|$)/.test(a) || /^-[a-zA-Z]*[iI]/.test(a));

/** The files `sed <args>` writes: those it edits in place, and those its script names. */
export function sedWrites(args: readonly string[]): string[] {
  const words: string[] = [];
  const scripts: string[] = [];
  let scripted = false;
  let emptyScript = false;
  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i] as string;
    const next = args[i + 1];
    if (arg === "--") {
      words.push(...args.slice(i + 1));
      break;
    }
    if (GIVES_SCRIPT.test(arg)) scripted = true;
    if (TAKES_WORD.test(arg)) {
      if (/e$|expression$/.test(arg) && next !== undefined) scripts.push(next);
      i += 1;
    } else if (/^(?:-[a-hj-zA-HJ-Z]*e.|--expression=)/.test(arg)) scripts.push(arg);
    // BSD's suffix. GNU's `sed` takes an empty word for its script instead (`emptyScript`).
    else if (BARE_IN_PLACE.test(arg) && next !== undefined && SUFFIX.test(next)) {
      emptyScript ||= next === "";
      i += 1;
    } else if (!arg.startsWith("-") || arg === "-") words.push(arg);
  }
  // Read GNU's way, the first word is a file too: with `-n` it is left empty, and a word that
  // stands alone has no script beside it. Otherwise it is written back as it was.
  const first = emptyScript && (words.length === 1 || args.some((a) => QUIET.test(a)));
  const files = scripted || first ? words : words.slice(1);
  if (!scripted && words[0] !== undefined) scripts.push(words[0]);
  const named = scripts
    .flatMap((s) => [...s.matchAll(SCRIPT_WRITES)].map((m) => (m[1] as string).trim()))
    .filter((name) => !isStream(name));
  return [...(sedEditsInPlace(args) ? files : []), ...named];
}
