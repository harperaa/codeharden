/**
 * Which ignored files a worktree may lose when it is removed: CodeHarden's reading, stricter than
 * upstream's (`docs/harden/UPSTREAM-DEVIATIONS.md`).
 *
 * Ignored files aren't in any commit or recovery snapshot, so removing the worktree deletes the
 * only copy. Build output can be made again; a person's own ignored files (a local config, notes,
 * a database) can't. Only a whole ignored folder named like build output counts as disposable. An
 * ignored file inside a folder git also tracks files in (`build/local.json` next to tracked build
 * scripts) is the user's, even when the folder has a build-output name.
 */

/** Folder names whose whole, ignored contents can be made again. */
export const HARDEN_DISPOSABLE_OUTPUT_FOLDERS: ReadonlySet<string> = new Set([
  "node_modules",
  "dist",
  ".cache",
  "coverage",
  "build",
  ".turbo",
  ".next",
  ".vite",
  "target",
  ".pnpm",
  ".output",
]);

/**
 * The reason a worktree must be kept because of its ignored files, or null when all of them may
 * go. `entries` is the output of
 * `git ls-files -z --others --ignored --exclude-standard --directory --no-empty-directory`, split
 * on NUL: a wholly ignored folder is listed once with a trailing `/`, while an ignored file in a
 * folder that also holds tracked files is listed by itself.
 */
export function hardenIgnoredOutputHazard(entries: readonly string[]): string | null {
  for (const entry of entries) {
    if (!entry) continue;
    if (!entry.endsWith("/")) return "Ignored files outside known build directories";
    const name = entry.slice(0, -1).split("/").pop() ?? "";
    if (!HARDEN_DISPOSABLE_OUTPUT_FOLDERS.has(name))
      return "Ignored files outside known build directories";
  }
  return null;
}
