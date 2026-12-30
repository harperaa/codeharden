/**
 * Characters that can make a text say something else than it shows. Everything a person decides on
 * goes through one of these, on the server's cards and in the UI, so no screen has its own idea of
 * what is visible.
 */

/** Characters nobody sees, or that change the order or the shape of what is around them. */
export const UNSEEN = /[\p{C}\p{Default_Ignorable_Code_Point}\u2028\u2029\u2800]/gu;
/** Tabs and line breaks shape a text too, but where code is shown they are seen to do so. */
const isLayout = (character: string) => character === "\n" || character === "\t";
/** What makes letters run the other way. */
const BIDI = /\p{Bidi_Control}/gu;

/** Whether a text holds anything unseen besides tabs and line breaks. */
export function hasUnseen(text: string): boolean {
  return (text.match(UNSEEN) ?? []).some((character) => !isLayout(character));
}

/** The text with `[U+202E]` in place of each unseen character, for showing exactly what is there. */
export const unseenMarked = (text: string): string =>
  text.replace(UNSEEN, (character) => (isLayout(character) ? character : codeOf(character)));

const codeOf = (character: string) =>
  `[U+${(character.codePointAt(0) ?? 0).toString(16).toUpperCase().padStart(4, "0")}]`;

/**
 * Somebody's words inside a sentence of ours (an issue's title, a question, the label of an
 * answer), so that they can't turn that sentence around. Joiners stay: some languages need them.
 */
export const withoutBidi = (text: string): string => text.replace(BIDI, "");
