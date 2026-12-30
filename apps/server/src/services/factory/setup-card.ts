import { UNSEEN } from "@codeden/contracts";

/**
 * Names on the cards that ask for a person's yes (`setup-agreement.ts`). An agent can name a
 * project and choose its folder, and a repository its branches, so none of them may read as part of
 * the question, hide what it says or push it off the card: each stands in quotes it can't close,
 * on one line, in letters that can be seen, at a length that fits.
 */

/** The text on one line, with nothing unseen in it and no quote that could end the card's own. */
function plain(text: string): string {
  return (
    text
      .replace(/[\s\p{Z}]+/gu, " ")
      .replace(UNSEEN, "")
      .replace(/["\u201C-\u201F\u00AB\u00BB\u2033\u2036\u301D-\u301F\uFF02]/gu, "'")
      // More marks on one letter than any language writes run over the lines around it.
      .replace(/(\p{M}{3})\p{M}+/gu, "$1")
      .trim()
  );
}

/** A name in quotes, cut to `max` characters. */
export function quoted(name: string, max = 60): string {
  const letters = [...plain(name)];
  const shown = letters.length > max ? `${letters.slice(0, max - 1).join("")}…` : letters.join("");
  return `\u201C${shown || "no name"}\u201D`;
}

/** A folder in quotes. A long one keeps its end, which tells it apart. */
export function quotedFolder(path: string, max = 120): string {
  const letters = [...plain(path)];
  const shown = letters.length > max ? `…${letters.slice(1 - max).join("")}` : letters.join("");
  return `\u201C${shown}\u201D`;
}

const number = (character: string) =>
  `[U+${(character.codePointAt(0) ?? 0).toString(16).toUpperCase().padStart(4, "0")}]`;

/**
 * Text that is itself what the question is about (a protected area), in quotes: what can't be
 * seen is shown by its number instead of left out, so two that differ never look the same.
 */
export function quotedExactly(text: string, max = 80): string {
  return quoted(text.replace(UNSEEN, number), max);
}

/** The same with every letter beyond plain English by its number; null when there is none. */
export function spelledOut(text: string): string | null {
  return /^[\x20-\x7e]*$/.test(text) ? null : quoted(text.replace(/[^\x20-\x7e]/gu, number), 200);
}
