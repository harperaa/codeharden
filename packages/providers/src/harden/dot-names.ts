/**
 * Names made only of dots (§11.2, #235). This module is CodeHarden's: upstream's `isInside`
 * (`../policy/paths`) asks `climbsOut` in one line instead of testing `rel.startsWith("..")`.
 *
 * A relative path leaves its folder when its first name is `..`. Upstream's test also counted
 * any first name that only starts with two dots, so a name of three or more dots in a folder
 * (Go's package pattern `./...`, a `...` in a one-liner) read as outside it. Session worktrees
 * live in CodeDen's home, so `go build ./...` in a session's own worktree read as "CodeDen's own
 * home" and asked at every level. Here such a name is a name in the folder, as the file system
 * has it (on Windows too, which reads it as a name, or trims a last one to the folder itself).
 *
 * A first name that starts with `..` and has more after it (`..x`) still counts as climbing out:
 * a variable may have been glued onto `..` (`..$X`), and on Windows a name's trailing spaces and
 * dots are dropped, so `".. \x"` opens `..\x`, beside the folder. A word whose dots come from where
 * the shell is (`$PWD../x`, `$(pwd)...`) is read where it leads before it gets here
 * (`./here-glued`, CodeHarden's own).
 *
 * `climbsOut` is upstream's comparison from #665 (3a049647b), taken alone: the rest of that change
 * (where the shell is, `$(pwd)/x`, `(Get-Location)`, read as the folder itself) is not in `harden`.
 */

/** A name of three or more dots and nothing else. */
const DOTS_ONLY = /^\.{3,}$/;

/** True when the relative path `rel` (from `path.relative`) leaves the folder it is relative to. */
export function climbsOut(rel: string): boolean {
  const first = rel.split(/[\\/]/, 1)[0] ?? "";
  return first.startsWith("..") && !DOTS_ONLY.test(first);
}
