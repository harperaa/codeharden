/**
 * Characters a file name shouldn't have (CodeHarden), written once for the server and the page:
 * control (a newline, C0 and C1), format (zero-width, right-to-left override and the like), lone
 * surrogates, private-use and unassigned code points, line and paragraph separators, and every
 * space but the plain one (a no-break or thin space looks like a space). Such a name can look like
 * another file, hide part of itself or slip past a pattern, so the server treats it as protected
 * and a merge of it isn't offered from the Dashboard; the page shows each such character as
 * ⟨U+…⟩.
 */
export const UNUSUAL_PATH_CHARACTER = /[\p{Cc}\p{Cf}\p{Cs}\p{Co}\p{Cn}\p{Zl}\p{Zp}]|[^\P{Zs} ]/u;

/** Whether a path has a character from `UNUSUAL_PATH_CHARACTER`. */
export function hasUnusualPathCharacter(path: string): boolean {
  return UNUSUAL_PATH_CHARACTER.test(path);
}

/** A path as a person is shown it: every unusual character written as ⟨U+…⟩. */
export function visibleUnusualPath(path: string): string {
  return path.replace(
    new RegExp(UNUSUAL_PATH_CHARACTER.source, "gu"),
    (c) => `⟨U+${(c.codePointAt(0) ?? 0).toString(16).toUpperCase().padStart(4, "0")}⟩`,
  );
}
