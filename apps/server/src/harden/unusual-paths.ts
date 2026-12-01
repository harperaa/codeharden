/**
 * File names with unusual characters (CodeHarden): control characters (a newline, C0 and C1),
 * format characters (zero-width, right-to-left override and the like) and line or paragraph
 * separators. Such a name can look like another file, hide part of itself, or slip past a
 * pattern that stops at a line break, so it is treated as protected wherever paths are checked
 * (fail closed): the factory's protected-path check reads `unusualPathWhy` through one call site
 * (`services/factory/policy.ts`, `protectedHits`), and the Dashboard blocks a merge from here.
 */
const UNUSUAL = /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u;

/** The reason a protected-path check gives such a path. */
export const UNUSUAL_PATH_WHY = "paths with unusual characters are treated as protected";

export function hasUnusualCharacters(path: string): boolean {
  return UNUSUAL.test(path);
}

/** `UNUSUAL_PATH_WHY` for a path with unusual characters, null for any other. */
export function unusualPathWhy(path: string): string | null {
  return hasUnusualCharacters(path) ? UNUSUAL_PATH_WHY : null;
}
