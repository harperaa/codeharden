/**
 * The element a click's error names as being in the way. This module is CodeHarden's: upstream's
 * `browser/failure.ts` reads it with one pattern that also takes an optional ` from … subtree` off
 * the end. Here the pattern only takes off what every such line ends in, and a function looks for
 * the rest once, so the time it takes grows with the length of the line and no faster.
 */

/** A line that says something covers the element; the first group is what the line says it is. */
export const COVERED = /^(.+) intercepts pointer events$/;

const FROM = " from ";
const SUBTREE = " subtree";

/** `<b>…</b>` of `<b>…</b> from <div>…</div> subtree`; any other text as it is. */
export function coveringElement(text: string): string {
  if (!text.endsWith(SUBTREE)) return text;
  const from = text.indexOf(FROM, 1);
  const named = from > 0 && from + FROM.length < text.length - SUBTREE.length;
  return named ? text.slice(0, from) : text;
}
