/**
 * CodeHarden: a part of a write or delete target that the shell fills in with one file name, never
 * a path (#223). `curl -o "public/products/$(basename "$u").jpg"` in a loop over downloaded links
 * names a file directly in `public/products`, whatever `$u` holds, but the substitution made the
 * whole target "a path only known when the command runs" (`../policy/variables`), which asks as
 * a write outside the worktree, Full included.
 *
 * Two forms are known to give one name:
 *
 * - `$(basename …)`, with nothing else run inside: its output holds no `/`, except `/` alone (for
 *   a word made of slashes only), and may be `.` or `..`;
 * - `${name##*}` + `/`: the value after its last `/`, which may be empty, `.` or `..`.
 *
 * Such a part is taken as a plain name only where none of that can climb out or start over from
 * the root, so the target is then judged as written, like any other path:
 *
 * - a POSIX shell (a Windows shell may read `\` as a separator, which `${name##*}` + `/` keeps);
 * - not at the start of the target, so a `/` can't make it absolute;
 * - the only such part in its folder name;
 * - the rest of its folder name, before it and after it, each either empty or holding a character
 *   other than `.`, and not both empty: so neither side becomes `.` or `..` when the part is `/`,
 *   and the whole name is never `.` or `..`.
 *
 * Every other variable and substitution stays, and keeps the target unknown.
 */
import { isWin, type PathContext } from "../policy/paths";

/**
 * The parts known to give one file name. `basename`'s words hold no substitution, pipe, list,
 * redirection or line break, so nothing else in the parentheses prints.
 */
const NAME_PART = /\$\(basename[ \t][^()`|;&<>\n\r]*\)|\$\{[A-Za-z_]\w*##\*\/\}/g;
/**
 * True when a `$(basename …)` part prints names one per line: no `-z` or `--zero` among its words,
 * and every expansion in double quotes, so a value can't add that option by splitting into words.
 * Names joined with a NUL byte (`basename -z -a / .. /`) lose the byte in bash's substitution and
 * become `/../`.
 */
function linesOnly(part: string): boolean {
  if (!part.startsWith("$(")) return true;
  const unquoted = part.replace(/"[^"]*"|'[^']*'/g, " ");
  return !/\$/.test(unquoted.slice(2)) && !/[\s"']-(?:-z|[a-zA-Z]*z)/.test(part);
}

/** A placeholder for a name part: one plain file name. */
const NAME = "_";

/** True when `side` (the text beside a name part in its folder name) can't be `.` or `..`. */
const plainSide = (side: string): boolean => side === "" || /[^.]/.test(side);

/**
 * `target` with each part that stands for one file name (as above) replaced by a plain name, for
 * the check whether a target is only known when the command runs. Unchanged on Windows.
 */
export function hardenWithoutNameParts(target: string, ctx: PathContext): string {
  if (isWin(ctx)) return target;
  const parts = [...target.matchAll(NAME_PART)];
  if (parts.length === 0) return target;
  // The folder separators: the slashes outside the parts (`${u##*}` + `/` holds one).
  let masked = target;
  for (const m of parts) {
    masked =
      masked.slice(0, m.index) + "#".repeat(m[0].length) + masked.slice(m.index + m[0].length);
  }
  let out = "";
  let from = 0;
  for (const m of parts) {
    const at = m.index;
    const part = m[0];
    const start = masked.lastIndexOf("/", at - 1) + 1;
    const slash = masked.indexOf("/", at + part.length);
    const end = slash < 0 ? target.length : slash;
    const alone = parts.filter((p) => p.index >= start && p.index < end).length === 1;
    const before = target.slice(start, at);
    const after = target.slice(at + part.length, end);
    const plain =
      at > 0 &&
      alone &&
      linesOnly(part) &&
      plainSide(before) &&
      plainSide(after) &&
      /[^.]/.test(before + after);
    out += target.slice(from, at) + (plain ? NAME : part);
    from = at + part.length;
  }
  return out + target.slice(from);
}
