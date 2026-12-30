import { DOCUMENT } from "../../../model/documents";

/**
 * An agent writes Markdown. Here it speaks, so only what helps reading is kept: paragraphs,
 * lists, code, links and stress. The text is cut into words, because words develop one line at a
 * time while more of the message is still on its way.
 */
export interface Word {
  text: string;
  /** Where it stands in the text it was cut from. */
  start: number;
  end: number;
  /** Which block it belongs to; a new number begins a new paragraph, item or line of code. */
  block: number;
  kind: "text" | "item" | "code" | "document";
  /** What stands before an item: a dot or its number. */
  marker?: string;
  /** Follows the word before it without a space. */
  joined: boolean;
  /** Begins a new line inside its block. */
  newLine: boolean;
  strong: boolean;
  code: boolean;
}

const ITEM = /^\s*(?:([-*•])|(\d+)[.)])\s+(.*)$/;
const HEADING = /^#{1,6}\s+(.*)$/;
const FENCE = /^\s*```/;
/** Code, and the marks around stressed words. Links are told apart from the text (`DenLink`). */
const INLINE = /`([^`]+)`|(\*\*|__)/g;
/** A link or a piece of code that is not closed after this many characters is just text. */
const LONGEST_SPAN = 300;

export function wordsOf(text: string): Word[] {
  const words: Word[] = [];
  let block = 0;
  let inFence = false;
  let continues = false;
  let next = 0;
  for (const line of text.split("\n")) {
    const start = next;
    next += line.length + 1;
    if (FENCE.test(line)) {
      inFence = !inFence;
      continues = false;
      continue;
    }
    if (inFence) {
      block++;
      const end = start + line.length;
      words.push({ ...PLAIN, text: line || " ", start, end, block, kind: "code", code: true });
      continue;
    }
    if (line === DOCUMENT) {
      block++;
      words.push({ ...PLAIN, text: "", start, end: next - 1, block, kind: "document" });
      continues = false;
      continue;
    }
    if (!line.trim()) {
      continues = false;
      continue;
    }
    const item = ITEM.exec(line);
    const heading = HEADING.exec(line);
    if (item || heading || !continues) block++;
    const newLine = continues && !item && !heading;
    const kind = item ? "item" : "text";
    const marker = item ? (item[2] ? `${item[2]}.` : "•") : undefined;
    const content = item?.[3] ?? heading?.[1] ?? line;
    // What is cut off stands before the content, never behind it.
    const spoken = inline(content, start + line.length - content.length, heading !== null);
    spoken.forEach((word, i) => {
      words.push({ ...word, block, kind, marker, newLine: newLine && i === 0 });
    });
    continues = !item && !heading;
  }
  return words;
}

/** Words that are only words: nothing in them is a mark, and every line stays a line. */
export function rawWordsOf(text: string): Word[] {
  const words: Word[] = [];
  let block = 0;
  let continues = false;
  let next = 0;
  for (const line of text.split("\n")) {
    const start = next;
    next += line.length + 1;
    if (!line.trim()) {
      continues = false;
      continue;
    }
    if (!continues) block++;
    for (const { 0: word, index } of line.matchAll(/\S+/g)) {
      const at = start + index;
      const newLine = continues && words.at(-1)?.block === block && index === line.search(/\S/);
      words.push({
        ...PLAIN,
        text: word,
        start: at,
        end: at + word.length,
        block,
        kind: "text",
        newLine,
      });
    }
    continues = true;
  }
  return words;
}

/** The part of a message that will not change any more while the rest is on its way. */
export function settledPart(text: string, isReply: boolean): string {
  if (text.endsWith(DOCUMENT)) return text;
  const upTo = Math.max(text.lastIndexOf(" "), text.lastIndexOf("\n")) + 1;
  const settled = text.slice(0, upTo);
  if (!isReply) return settled;
  const lineStart = settled.lastIndexOf("\n") + 1;
  const line = settled.slice(lineStart);
  const open = [
    line.lastIndexOf("["),
    (line.split("`").length - 1) % 2 ? line.lastIndexOf("`") : -1,
  ];
  const cut = Math.max(...open);
  const unfinished = cut >= 0 && line.length - cut < LONGEST_SPAN;
  const closed = /^\[[^\]]*\](?!\()|^\[[^\]]+\]\(\S+?\)/.test(line.slice(cut));
  return unfinished && !closed ? settled.slice(0, lineStart + cut) : settled;
}

const PLAIN: Omit<Word, "text" | "start" | "end" | "block" | "kind"> = {
  joined: false,
  newLine: false,
  strong: false,
  code: false,
};

type InlineWord = Omit<Word, "block" | "kind" | "marker">;

function inline(line: string, from: number, heading: boolean): InlineWord[] {
  const words: InlineWord[] = [];
  let strong = heading;
  let spaced = true; // whether a space came before what is added next
  const add = (start: number, end: number, look: Partial<InlineWord>) => {
    let at = from + start;
    for (const bit of line.slice(start, end).split(/(\s+)/)) {
      const place = { start: at, end: at + bit.length };
      at = place.end;
      if (!bit) continue;
      if (!bit.trim()) {
        spaced = true;
        continue;
      }
      words.push({ ...PLAIN, strong, ...look, ...place, text: bit, joined: !spaced });
      spaced = false;
    }
  };
  let at = 0;
  for (const match of line.matchAll(INLINE)) {
    add(at, match.index, {});
    at = match.index + match[0].length;
    if (match[1] !== undefined) add(match.index + 1, at - 1, { code: true });
    else strong = heading || !strong;
  }
  add(at, line.length, {});
  return words;
}
