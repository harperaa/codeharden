/**
 * The owner's own sentences in a message of theirs. What stands in a code block, behind `>` or
 * in quotation marks is something they pasted or quoted, so it isn't there for anyone who looks
 * for their words. Everything here takes time in step with the length of the text.
 */

export const squash = (text: string) =>
  text
    .replace(/[\u2018\u2019]/g, "'")
    .replace(/[\u201c\u201d]/g, '"')
    .replace(/\s+/g, " ")
    .trim();

export interface Sentence {
  /** As they wrote it: what is kept and shown. */
  text: string;
  /** What is read: lower case, with a lone "x" for each quoted part and inline code. */
  read: string;
  /** Lines after the message's first one that isn't empty; 0: it is in that first line. */
  line: number;
}

/** Every kind of line break ends a line. */
const linesOf = (text: string) => text.split(/\r\n?|[\n\v\f\u0085\u2028\u2029]/);

/** The text without fenced code blocks (an open one runs to the end) and `>` lines. */
export function ownText(text: string): string {
  const kept: string[] = [];
  let fence: string | null = null;
  for (const line of linesOf(text)) {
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

/** Stands for a character of a quoted part, so the text keeps its length. */
const HIDDEN = "\ue000";
const HIDDEN_RUN = /\ue000+/g;
const WORD = /[\p{L}\p{N}_]/u;

/** Where the quotation that opens at `from` ends; -1: it never does. */
function closes(text: string, from: number): number {
  const mark = text[from] as string;
  if (mark !== "'") return text.indexOf(mark, from + 1);
  for (let i = from + 1; i < text.length; i += 1) {
    if (text[i] !== "'" || /\s/.test(text[i - 1] ?? " ")) continue;
    if (!WORD.test(text[i + 1] ?? " ")) return i;
  }
  return -1;
}

/** The text with every quoted part and inline code hidden, at the same length. */
function hideQuoted(text: string): string {
  const plain = text.replace(/[\u2018\u2019]/g, "'").replace(/[\u201c\u201d\u201e]/g, '"');
  const out: string[] = [];
  // A mark that isn't closed once isn't closed later either: looked for only once each.
  const open = new Set<string>();
  let at = 0;
  for (let i = 0; i < plain.length; i += 1) {
    const mark = plain[i] as string;
    const before = plain[i - 1] ?? " ";
    const starts =
      mark === "`" ||
      (mark === '"' && !/\d/.test(before)) ||
      (mark === "'" && !WORD.test(before) && /\S/.test(plain[i + 1] ?? " "));
    if (!starts || open.has(mark)) continue;
    let end = closes(plain, i);
    if (end === -1) {
      open.add(mark);
      // An open double quote is someone's words to the end; the others are just characters.
      if (mark !== '"') continue;
      end = plain.length - 1;
    }
    out.push(plain.slice(at, i), plain.slice(i, end + 1).replace(/[^\n]/g, HIDDEN));
    at = end + 1;
    i = end;
  }
  out.push(plain.slice(at));
  return out.join("");
}

/** The owner's own sentences and lines, in order. */
export function sentencesOf(text: string): Sentence[] {
  const own = ownText(text);
  const hidden = hideQuoted(own);
  // Counted in what they sent, so a quote or a code block on top is the first line too.
  const first = linesOf(text).findIndex((line) => line.trim() !== "");
  const out: Sentence[] = [];
  let from = 0;
  for (const [index, line] of hidden.split("\n").entries()) {
    // Sentences end in the hidden text, so a quotation is never cut in two.
    for (const part of line.split(/(?<=[.!?\u2026]\s)/)) {
      const shown = squash(own.slice(from, from + part.length));
      const read = squash(part.replace(HIDDEN_RUN, " x ")).toLowerCase();
      if (shown !== "") out.push({ text: shown, read, line: index - first });
      from += part.length;
    }
    from += 1;
  }
  return out;
}

/** The text with its quoted parts left out ("…"), for showing. */
export const withoutQuoted = (text: string) =>
  squash(hideQuoted(text).replace(HIDDEN_RUN, "\u2026"));

export interface Clause {
  text: string;
  /** The word that joins it to the one before; empty when only punctuation does. */
  joined: string;
  /** Punctuation stands between it and the one before. */
  apart: boolean;
}

const JOINING =
  "and|but|then|or|nor|so(?! be it)|without|except|instead of|rather than|apart from|aside from|other than|excluding|including|until|unless|before|after";
const JOINS = new RegExp(`^(${JOINING})\\b\\s*`);
const JOIN_AT = new RegExp(`(?<![\\w'-])(?=(?:${JOINING})\\b)`);

/** "@sam, @lee and @ann" is one list of people, not three parts. */
const PEOPLE = /(@[\w-]+(?:\[bot\])?)(?:, and |, | and )(?=@[\w-])/g;

/** A sentence, as it is read, in its parts. */
export function clausesOf(read: string): Clause[] {
  const out: Clause[] = [];
  let apart = false;
  // Not the comma of "$1,000", nor the colon of "10:30".
  for (const stretch of read
    .replace(PEOPLE, "$1 ")
    .split(/,(?!\d{3}\b)|[;()\u2013\u2014]|:(?=\s|$)|\s-+\s/)) {
    for (const part of stretch.split(JOIN_AT)) {
      const joined = JOINS.exec(part.trim())?.[1] ?? "";
      const text = squash(part.trim().replace(JOINS, "")).replace(/[\s.!?\u2026]+$/, "");
      if (text === "" && joined === "") continue;
      const before = out.at(-1);
      // "then" after another joining word stands alone: it joins the next part.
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
