/**
 * Lines of git's patches (docs/harden/UPSTREAM-DEVIATIONS.md, row 46). Each starts at the start of
 * the text or after "\n".
 */

/** Where a file's patch starts. */
export const FILE_START = /(?<![^\n])(?=diff --git )/;

/** Where a file's hunks start. */
export const HUNK_START = /(?<![^\n])@@ /;

/** A hunk header (`@@ -12,6 +14,7 @@ function name`): where the hunk is, not what it changes. */
export const HUNK_HEADER = /(?<![^\n])@@ -\d+(?:,\d+)? \+\d+(?:,\d+)? @@[^\n]*/g;

/** The lines of a file's patch before its hunks: its names, modes and what happened to it. */
export function hardenPatchHeader(patch: string): string[] {
  return (patch.split(HUNK_START, 1)[0] ?? "").split("\n");
}

/** What follows `start` on the first of these lines that begins with it. */
export function hardenAfter(lines: readonly string[], start: string): string | undefined {
  return lines.find((line) => line.startsWith(start))?.slice(start.length);
}
