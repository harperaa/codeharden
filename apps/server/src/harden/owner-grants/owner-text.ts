/**
 * The owner's own sentences in a message of theirs. What stands in a code block or behind `>` is
 * something they pasted or quoted, so it isn't there for anyone who looks for their words.
 */

export const squash = (text: string) =>
  text
    .replace(/[\u2018\u2019]/g, "'")
    .replace(/[\u201c\u201d]/g, '"')
    .replace(/\s+/g, " ")
    .trim();

export interface Sentence {
  text: string;
  /** The first of a paragraph: what the one before led up to ("The issue says:") has ended. */
  paragraph: boolean;
}

/** The text without fenced code blocks (an open one runs to the end) and `>` lines. */
export function ownText(text: string): string {
  const kept: string[] = [];
  let fence: string | null = null;
  for (const line of text.split(/\r?\n/)) {
    const bare = line.trim();
    const mark = /^(?:(?:[-*+]|\d{1,9}[.)])\s+)?(`{3,}|~{3,})/.exec(bare)?.[1];
    if (fence !== null) {
      if (mark?.startsWith(fence) && bare === mark) fence = null;
      kept.push("");
    } else if (mark) {
      fence = mark;
      kept.push("");
    } else {
      kept.push(/^(?:[-*+]\s+)*>/.test(bare) ? "" : line);
    }
  }
  return kept.join("\n");
}

/** The owner's own sentences and lines, in order. */
export function sentencesOf(text: string): Sentence[] {
  const out: Sentence[] = [];
  let paragraph = true;
  for (const line of ownText(text).split("\n")) {
    if (line.trim() === "") {
      paragraph = true;
      continue;
    }
    for (const part of line.split(/(?<=[.!?\u2026])\s+/)) {
      const sentence = squash(part);
      if (sentence === "") continue;
      out.push({ text: sentence, paragraph });
      paragraph = false;
    }
  }
  return out;
}

export interface Clause {
  text: string;
  /** The word that joins it to the one before; empty when only punctuation does. */
  joined: string;
  /** Punctuation stands between it and the one before. */
  apart: boolean;
}

const JOINS =
  /^(and|but|then|or|nor|so(?! be it)|without|except|instead of|rather than|including|until|unless|before|after)\b\s*/;
const JOIN_AT =
  /\b(?=(?:and|but|then|or|nor|so(?! be it)|without|except|instead of|rather than|including|until|unless|before|after)\b)/;

/** A sentence in its parts, lower case, with inline code and quoted speech taken out. */
export function clausesOf(sentence: string): Clause[] {
  const plain = squash(sentence)
    .toLowerCase()
    .replace(/`[^`]*`/g, " x ")
    .replace(/"[^"]*"/g, " x ");
  const out: Clause[] = [];
  let apart = false;
  for (const stretch of plain.split(/[,;:()\u2013\u2014]|\s-+\s/)) {
    for (const part of stretch.split(JOIN_AT)) {
      const joined = JOINS.exec(part.trim())?.[1] ?? "";
      const text = squash(part.trim().replace(JOINS, "")).replace(/[\s.!?\u2026]+$/, "");
      if (text === "" && joined === "") continue;
      // "then" after another joining word stands alone: it joins the next part.
      if (text === "") {
        out.push({ text: "", joined, apart });
        apart = false;
        continue;
      }
      const before = out.at(-1);
      if (before && before.text === "") {
        out.pop();
        out.push({ text, joined: joined || before.joined, apart: before.apart });
      } else {
        out.push({ text, joined, apart });
      }
      apart = false;
    }
    apart = true;
  }
  return out.filter((c) => c.text !== "");
}
