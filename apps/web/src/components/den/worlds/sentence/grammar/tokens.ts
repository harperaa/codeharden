/** Words with what they stand for: the page is made of these, and the press moves them one by one. */
export interface Token {
  text: string;
  /** Who it is from one page to the next. */
  key: string;
  /** Its place stays when the word itself changes: fourteen becomes fifteen. */
  slot?: boolean;
  /** The pieces of work it stands for; their agents' tool calls give it weight. */
  live?: string[];
  /** Gains weight only when something is said to it by this name (the number of what shipped). */
  pulse?: string;
  /** The phrase it belongs to: what a click on it opens, or the choice it is. */
  phrase?: string;
  tone?: "soft" | "needs" | "done" | "failed";
  /** A small raised number, like a footnote mark. */
  raised?: boolean;
  /** No space before it; `glued` also keeps it on the same line. */
  tight?: boolean;
  glued?: boolean;
  /** Never the last word of a line; `keep`: rather not. */
  bind?: boolean;
  keep?: boolean;
  /** Starts a new line; `pause`: with some air above it, where another voice begins. */
  newline?: boolean;
  pause?: boolean;
  heavy?: boolean;
  strong?: boolean;
  thin?: boolean;
  hair?: boolean;
  /** Your own words, said with more weight than its answers. */
  mine?: boolean;
  /** A line under it or through it. */
  rule?: "needs" | "strike" | "picked" | "link";
  /** The word it may grow out of, whoever said that ("stop" becomes "stopped"). */
  from?: string;
  /** Where it starts in the text field, for your own draft. */
  offset?: number;
  /** The title of something that has just shipped; its weight goes into the number. */
  news?: boolean;
  /** The word for the person reading: the first to leave when the factory goes dark. */
  person?: boolean;
}
type Loose = Omit<Token, "key"> & { key?: string };

const segmenter =
  typeof Intl.Segmenter === "function"
    ? new Intl.Segmenter(undefined, { granularity: "grapheme" })
    : null;
/** Scripts whose letters join or stack: a word of them is drawn as a whole. */
const JOINED = /[\u0590-\u08ff\u0900-\u109f\u1780-\u17ff\ufb1d-\ufeff]/;
const UNSPACED = /[\u3040-\u30ff\u3400-\u9fff\uac00-\ud7af\uff00-\uffef]/;

/** What a reader sees as one letter: an emoji or an accented letter stays whole. */
export function letters(text: string): string[] {
  if (JOINED.test(text)) return [text];
  return segmenter ? Array.from(segmenter.segment(text), (part) => part.segment) : [...text];
}

/** A word too long for a narrow page, in pieces that may go on the next line. */
function pieces(word: string): string[] {
  if (UNSPACED.test(word)) return letters(word);
  if (word.length <= 18 || JOINED.test(word)) return [word];
  const parts: string[] = [];
  for (const part of word.split(/(?<=[/\-_.:#?&=])|(?<=\p{Ll})(?=\p{Lu})/u)) {
    const all = letters(part);
    const last = parts.at(-1);
    if (last && last.length + all.length <= 10) parts[parts.length - 1] = last + part;
    else for (let i = 0; i < all.length; i += 12) parts.push(all.slice(i, i + 12).join(""));
  }
  return parts;
}

export function wordsOf(text: string): Pick<Token, "text" | "tight">[] {
  return text
    .split(/\s+/)
    .filter(Boolean)
    .flatMap((word) =>
      pieces(word).map((piece, i) => (i ? { text: piece, tight: true } : { text: piece })),
    );
}

/** One clause of the sentence, built word by word. */
export class Clause {
  readonly tokens: Loose[] = [];
  constructor(readonly phrase?: string) {}

  say(text: string, more: Partial<Token> = {}): this {
    for (const word of wordsOf(text)) this.tokens.push({ ...word, phrase: this.phrase, ...more });
    return this;
  }
  /** One word whose place stays when the word changes: a number, a verb. */
  slot(key: string, text: string, more: Partial<Token> = {}): this {
    this.tokens.push({ text, key, slot: true, phrase: this.phrase, ...more });
    return this;
  }
  /** Words carried by the work of agents. */
  work(text: string, ids: string[], more: Partial<Token> = {}): this {
    const before = this.tokens.length;
    this.say(text, { live: ids.length ? ids : undefined, ...more });
    const pair = this.tokens.at(-2);
    // "Working on" would rather not be split over two lines.
    if (pair && this.tokens.length - before === 2) pair.keep = true;
    return this;
  }
  /** A raised number after a title. */
  mark(number: number | null): this {
    if (number !== null)
      this.tokens.push({ text: `#${number}`, raised: true, glued: true, phrase: this.phrase });
    return this;
  }
  add(...clauses: Clause[]): this {
    for (const clause of clauses) this.tokens.push(...clause.tokens);
    return this;
  }
  /** A capital at its start: it stands as a statement of its own. */
  capitalise(): this {
    const first = this.tokens.find((token) => !token.raised);
    if (first) first.text = capital(first.text);
    return this;
  }
  /** A comma or full stop after the last real word; a raised number stays outside it. */
  end(mark: string): this {
    const last = this.tokens.findLast((token) => !token.raised);
    // A quoted title keeps its mark, and the comma goes after it.
    if (last) last.text = last.text.replace(/[,.]$/, "") + mark;
    return this;
  }
}

/** The first letter of a text as a capital, past any marks before it. */
const capital = (text: string) =>
  text.replace(
    /^(\P{L}*)(\p{L})/u,
    (_, marks: string, letter: string) => marks + letter.toUpperCase(),
  );

/** Clauses with commas and an "and" between them; `loose` leaves the comma before the "and" out. */
export function join(clauses: Clause[], { loose = false } = {}): Clause {
  const out = new Clause();
  clauses.forEach((clause, i) => {
    const last = i === clauses.length - 1;
    if (i) {
      if (!last || !loose) out.end(",");
      if (last) out.tokens.push({ text: "and" });
    }
    out.tokens.push(...clause.tokens.map((token) => ({ ...token })));
  });
  return out;
}

/** A capital at the start, and a key for every word: the same word twice is told apart by its turn. */
export function finish(clause: Clause, scope: string): Token[] {
  const seen = new Map<string, number>();
  return clause.capitalise().tokens.map((token) => {
    if (token.key) return { ...token, key: `${scope}/${token.key}` };
    const base = `${scope}:${token.phrase ?? ""}:${bare(token.text)}`;
    const turn = seen.get(base) ?? 0;
    seen.set(base, turn + 1);
    return { ...token, key: `${base}:${turn}` };
  });
}

/** A word without its case and marks, to recognise it on the next page. */
export const bare = (text: string): string => text.toLowerCase().replace(/[^\p{L}\p{N}#']/gu, "");

export const textOf = (tokens: Pick<Token, "text" | "raised" | "tight" | "glued">[]): string =>
  tokens
    .filter((token) => !token.raised)
    .map((token, i) => (i && !token.tight && !token.glued ? " " : "") + token.text)
    .join("");
