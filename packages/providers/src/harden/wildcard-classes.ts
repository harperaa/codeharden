/**
 * CodeHarden: a wildcard's `[...]` class that a regular expression can't hold (`./wildcard.ts` in
 * the policy folder). A range written backwards (`[z-a]`, or the `[-1` in a jq filter such as
 * `[.a, .commits[-1].b]`, which reads as the range `[`-`1`) makes the class's regular expression
 * invalid, and upstream then calls the whole pattern malformed: a check that asks "does it reach
 * CodeDen's home?" answers yes for any such word, wherever it points, and one that asks "does it
 * match a credential file?" answers no.
 *
 * No shell's class matches more than one character, so the class is read as one that matches any
 * single character, `/` included: whatever a shell takes it to mean (no character, the characters
 * it lists, or the range read some other way), this matches at least that. Every check then
 * judges the pattern as it would judge one with a `?` there, or wider, so nothing it would reach
 * is missed; only a pattern that can't reach the home or a credential file at all stops asking.
 */

/** A class body (regular expression syntax) that matches any one character. */
const ANY_CHARACTER = String.raw`\s\S`;

/**
 * A POSIX bracket expression inside a class (`[:alpha:]`, `[.x.]`, `[=x=]`). The class's `]`
 * then isn't the first one, so the text after the cut (`upstream's tokens`) is read wrongly and
 * any-one-character would be narrower than the shell; such a body stays as upstream reads it.
 */
const POSIX_BRACKET = /\[[:.=]/;

/**
 * `body`, the inside of a wildcard's `[...]` as a regular expression class body, or a body that
 * matches any one character when `[body]` is not a valid regular expression. A body holding a
 * POSIX bracket expression is returned as it is, so an invalid one keeps upstream's answer (a
 * malformed pattern, which the checks treat as reaching anywhere).
 */
export function wildcardClassBody(body: string): string {
  if (POSIX_BRACKET.test(body)) return body;
  try {
    new RegExp(`[${body}]`);
    return body;
  } catch {
    return ANY_CHARACTER;
  }
}
