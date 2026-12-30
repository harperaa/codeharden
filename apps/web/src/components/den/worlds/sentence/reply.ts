import type { DenLink, DenMessage } from "../../model/engine";
import { type Token, wordsOf } from "./grammar/tokens";

/**
 * How much of what the orchestrator says fits the page at full scale. A short reply is the page.
 * A long one, or one with paragraphs, lists or code, keeps its first sentence at full scale and
 * goes on below it at a reading size, with all its structure (`reader.tsx`). Nothing is cut off.
 */
export interface Reply {
  /** What is said at full scale. */
  tokens: Token[];
  /** For the reading size; null when everything fits the page. */
  body: { text: string; isMarkdown: boolean; links?: DenLink[] } | null;
  /** Where the links in `tokens` go, by phrase. */
  links: ReadonlyMap<string, string>;
}

/** Characters that still read as one thing said, rather than as a text. */
const SHORT = 230;
const LONGEST_LEDE = 150;
const MARKDOWN = /^[ \t]*(?:#{1,6}\s|[-*+]\s|\d+[.)]\s|>|\||```|~~~)|<\/?[a-z][^>]*>|!\[/im;
/** Several lines or a list are a text to read, whatever they are written in. */
const isText = (text: string) => /\n|^[ \t]*•/.test(text);
/** The first sentence, up to a mark that really ends it: "e.g." doesn't. */
const FIRST_SENTENCE = /^[^\n]*?[^\s.]{2,}[.!?:]["')\]]*(?=\s+["'([]*[\p{Lu}\d]|\s*\n|\s*$)/u;

const INLINE =
  /\[([^\]\n]+)\]\(([^)\s]+)(?:\s+"[^"]*")?\)|(\*\*|__)(\S(?:[^\n]*?\S)?)\3|`([^`\n]+)`|(https?:\/\/[^\s<>()]*[^\s<>().,;:!?'"])|\*(\S(?:[^\n*]*\S)?)\*/g;
/** The start of a link or an emphasis whose end hasn't arrived yet. */
const UNFINISHED = /\s?(?:\[[^\]]*|\[[^\]]*\]\([^)]*|\*\*[^*]*|`[^`]*)$/;

export function readReply(
  message: Pick<DenMessage, "id" | "text" | "markdown" | "links" | "streaming">,
): Reply {
  const isMarkdown = message.markdown !== undefined;
  const said = (message.markdown ?? message.text).trim();
  const words = (text: string) =>
    isMarkdown ? inline(message.id, text) : plainWords(message, text);
  /** What is read below: the end of the message, with the links that CodeDen itself put there. */
  const bodyOf = (text: string) => {
    if (isMarkdown) return { text, isMarkdown };
    const from = message.text.trimEnd().length - text.length;
    const links = (message.links ?? []).filter(({ start }) => start >= from);
    const here = links.map((link) => ({
      ...link,
      start: link.start - from,
      end: link.end - from,
    }));
    return { text, isMarkdown, ...(here.length ? { links: here } : {}) };
  };
  const isLong = isText(said) || (isMarkdown && MARKDOWN.test(said)) || message.text.length > SHORT;
  if (!isLong) {
    const isCut = isMarkdown && message.streaming;
    return { ...words(isCut ? said.replace(UNFINISHED, "") : said), body: null };
  }
  const heading = isMarkdown ? /^#{1,6}\s+([^\n]+)(?:\n|$)/.exec(said) : null;
  const firstLine = said.split("\n")[0] ?? "";
  const canLead = !/^\s*•/.test(firstLine) && !(isMarkdown && MARKDOWN.test(firstLine));
  const lede = heading?.[1] ?? (canLead ? (FIRST_SENTENCE.exec(said)?.[0] ?? "") : "");
  if (!lede || lede.length > LONGEST_LEDE)
    return { tokens: [], body: bodyOf(said), links: new Map() };
  const rest = said.slice(heading ? heading[0].length : lede.length).trim();
  return { ...words(lede), body: rest ? bodyOf(rest) : null };
}

/** Text that is only text: nothing in it is a mark, but its links still lead somewhere. */
function plainWords(
  { id, text: whole, links: ranges = [] }: Pick<DenMessage, "id" | "text" | "links">,
  text: string,
): Pick<Reply, "tokens" | "links"> {
  const links = new Map<string, string>();
  const phraseOf = new Map<DenLink, string>();
  let at = whole.indexOf(text);
  const tokens = wordsOf(text).map(
    (word, i): Token => ({ ...word, key: `${id}:${i}`, slot: true }),
  );
  for (const token of tokens) {
    const start = whole.indexOf(token.text, at);
    if (start >= 0) at = start + token.text.length;
    const range = ranges.find((link) => start >= 0 && start < link.end && at > link.start);
    if (range) {
      const phrase = phraseOf.get(range) ?? `a:${links.size}`;
      phraseOf.set(range, phrase);
      links.set(phrase, range.href);
      Object.assign(token, { phrase, rule: "link" });
      continue;
    }
    if (!/^https?:\/\/\S+$/.test(token.text)) continue;
    const phrase = `a:${links.size}`;
    links.set(phrase, token.text.replace(/[.,;:!?)]+$/, ""));
    Object.assign(token, { phrase, rule: "link" });
  }
  return { tokens, links };
}

function inline(id: string, text: string): Pick<Reply, "tokens" | "links"> {
  const tokens: Token[] = [];
  const links = new Map<string, string>();
  const add = (part: string, more: Partial<Token> = {}) => {
    const joins = tokens.length > 0 && !/^\s/.test(part) && !endsOpen;
    for (const [i, word] of wordsOf(part).entries())
      tokens.push({
        ...word,
        ...(i === 0 && joins ? { glued: true } : {}),
        key: `${id}:${tokens.length}`,
        slot: true,
        ...more,
      });
    if (part) endsOpen = /\s$/.test(part);
  };
  let endsOpen = true;
  let from = 0;
  for (const match of text.matchAll(INLINE)) {
    add(text.slice(from, match.index));
    const [whole, label, address, , bold, code, bare, italic] = match;
    const url = address ?? bare;
    if (url && isWebAddress(url)) {
      const phrase = `a:${links.size}`;
      links.set(phrase, url);
      add(label ?? shortAddress(url), { phrase, rule: "link" });
    } else add(label ?? bold ?? code ?? bare ?? italic ?? whole, bold ? { strong: true } : {});
    from = match.index + whole.length;
  }
  add(text.slice(from));
  return { tokens, links };
}

export const isWebAddress = (url: string): boolean => /^(https?:\/\/|mailto:)/i.test(url);

function shortAddress(url: string): string {
  const short = url.replace(/^https?:\/\/(www\.)?/, "").replace(/\/$/, "");
  return short.length > 42 ? `${short.slice(0, 40)}…` : short;
}

/** Your own words, at full scale while they fit it. */
export function yourWords(id: string, text: string): Token[] {
  return text
    .trim()
    .split("\n")
    .flatMap((line, row) =>
      wordsOf(line).map((word, i) => ({
        ...word,
        newline: row > 0 && i === 0,
        mine: true,
        slot: true,
      })),
    )
    .map((word, i) => ({ ...word, key: `${id}:${i}` }));
}
export const fitsPage = (text: string): boolean =>
  text.trim().length <= SHORT && text.trim().split("\n").length <= 6;

/** The draft as it is typed: every word knows where it starts, so the caret can stand in it. */
export function draftWords(text: string, selection: [from: number, to: number] | null): Token[] {
  const tokens: Token[] = [];
  let isNewline = false;
  for (const match of text.matchAll(/\n|[^\s]+/g)) {
    if (match[0] === "\n") {
      isNewline = tokens.length > 0;
      continue;
    }
    let offset = match.index;
    for (const word of wordsOf(match[0])) {
      const end = offset + word.text.length;
      const isPicked = selection !== null && offset < selection[1] && end > selection[0];
      tokens.push({
        ...word,
        key: `d:${tokens.length}`,
        slot: true,
        mine: true,
        offset,
        newline: isNewline,
        ...(isPicked ? { phrase: "picked", rule: "picked" as const } : {}),
      });
      offset = end;
      isNewline = false;
    }
  }
  return tokens;
}
