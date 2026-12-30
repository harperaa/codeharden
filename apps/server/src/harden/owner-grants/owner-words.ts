import { type OwnerGrantCover, redactSecrets } from "@codeden/contracts";
import { ownText, squash } from "./owner-text";
import { readOwner } from "./word-covers";

/**
 * Finding a manager's quote in what the owner wrote, and what those words give
 * (`word-covers.ts`). The words must be there as they are; spaces, line breaks, letter case and
 * the shape of quotation marks don't count.
 */

/** Shorter quotes must be the whole message ("Yes", "Go ahead"): a few words prove little. */
const MIN_QUOTE = 12;
/** The most of the owner's text a grant keeps. */
const MAX_KEPT = 2000;
/** The most pull requests a grant keeps as left out; more than these give nothing. */
const MAX_LEFT_OUT = 40;

/** Something the owner said: a message, or an answer with the question it answers. */
export interface OwnerText {
  text: string;
  /** What they were answering, in the manager's words; null when it wasn't an answer. */
  asked: string | null;
}

export interface OwnerWords {
  words: string;
  covers: OwnerGrantCover[];
}

const bare = (text: string) =>
  squash(text)
    .toLowerCase()
    .replace(/^["'\s]+|["'\s.!?]+$/g, "");

/**
 * The owner's words `quote` is from, as whole sentences with what they give, or null when it
 * isn't in what they said. Whole sentences, so a "don't" the quote left out is kept, in the grant
 * and in what the owner is told, with the pull requests they left out and the question a yes
 * answers after them. Tokens are taken out: the words go into events and prompts.
 */
export function ownerWords(said: OwnerText, quote: string): OwnerWords | null {
  const wanted = bare(quote);
  if (wanted === "") return null;
  const { sentences, yesTo, leftOut } = readOwner(said.text, said.asked);
  const whole = wanted === bare(ownText(said.text));
  if (!whole && wanted.length < MIN_QUOTE) return null;

  const joined = sentences.map((s) => s.text).join(" ");
  const from = whole ? 0 : joined.toLowerCase().indexOf(wanted);
  if (from === -1) return null;
  const to = whole ? joined.length : from + wanted.length;
  const kept: typeof sentences = [];
  let start = -1;
  let at = 0;
  for (const sentence of sentences) {
    if (at < to && at + sentence.text.length > from) {
      if (start === -1) start = at;
      kept.push(sentence);
    }
    at += sentence.text.length + 1;
  }
  const answers = yesTo !== null && kept[0] === sentences[0];
  const without = leftOut.slice(0, MAX_LEFT_OUT).map((n) => `#${n}`);
  const after = [
    without.length > 0 ? ` (not ${without.join(", ")})` : "",
    answers ? ` (to: “${redactSecrets(yesTo)}”)` : "",
  ].join("");
  const text = kept.map((s) => s.text).join(" ");
  const covers = new Set(kept.flatMap((s) => s.covers));
  if (leftOut.length > MAX_LEFT_OUT) covers.delete("merge");
  return {
    words: `${around(text, from - start, to - start, MAX_KEPT - after.length)}${after}`,
    covers: [...covers],
  };
}

/** Kept words in their parts: the owner's own, what they left out, and what a yes answers. */
export function partsOf(words: string): { own: string; leftOut: number[]; asked: string | null } {
  const yes = / \(to: \u201c([\s\S]*)\u201d\)$/.exec(words);
  const rest = yes ? words.slice(0, yes.index) : words;
  const not = / \(not (#\d+(?:, #\d+)*)\)$/.exec(rest);
  return {
    own: not ? rest.slice(0, not.index) : rest,
    leftOut: (not?.[1] ?? "").split(", ").flatMap((n) => (n ? [Number(n.slice(1))] : [])),
    asked: yes?.[1] ?? null,
  };
}

/** At most `max` characters of the text, with the quoted words in the middle; tokens out. */
function around(text: string, from: number, to: number, max: number): string {
  const clean = redactSecrets(text);
  if (clean.length <= max) return clean;
  // Taking a token out moves what follows; the words themselves are looked up again.
  const moved = clean === text ? from : Math.max(0, clean.indexOf(text.slice(from, to)));
  const spare = Math.max(0, max - 2 - (to - from));
  const start = Math.min(Math.max(0, moved - Math.floor(spare / 2)), clean.length - (max - 2));
  const end = start + max - 2;
  return `${start > 0 ? "…" : ""}${clean.slice(start, end)}${end < clean.length ? "…" : ""}`;
}
