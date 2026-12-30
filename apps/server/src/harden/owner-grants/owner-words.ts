/**
 * Finding a manager's quote in what the owner wrote. The words must be there as they are; spaces,
 * line breaks, letter case and the shape of quotation marks don't count.
 */

/** Shorter quotes must be the whole message ("Yes", "Go ahead"): a few words prove little. */
const MIN_QUOTE = 12;
/** The most of the owner's text a grant keeps. */
const MAX_KEPT = 2000;

const squash = (text: string) =>
  text
    .replace(/[\u2018\u2019]/g, "'")
    .replace(/[\u201c\u201d]/g, '"')
    .replace(/\s+/g, " ")
    .trim();

const bare = (text: string) =>
  squash(text)
    .toLowerCase()
    .replace(/^["'\s]+|["'\s.!?]+$/g, "");

/** The owner's text in sentences and lines. */
const sentences = (text: string) =>
  text
    .split(/\n+|(?<=[.!?])\s+/)
    .map(squash)
    .filter((s) => s !== "");

/**
 * The owner's words `quote` is from, as whole sentences, or null when it isn't in `text`. Whole
 * sentences, so a "don't" the quote left out is kept, in the grant and in what the owner is told.
 */
export function ownerWords(text: string, quote: string): string | null {
  const wanted = bare(quote);
  if (wanted === "") return null;
  if (wanted === bare(text)) return squash(text).slice(0, MAX_KEPT);
  if (wanted.length < MIN_QUOTE) return null;
  const parts = sentences(text);
  const joined = parts.join(" ");
  const from = joined.toLowerCase().indexOf(wanted);
  if (from === -1) return null;
  const to = from + wanted.length;
  const kept: string[] = [];
  let at = 0;
  for (const part of parts) {
    if (at < to && at + part.length > from) kept.push(part);
    at += part.length + 1;
  }
  return kept.join(" ").slice(0, MAX_KEPT);
}
