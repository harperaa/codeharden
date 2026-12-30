import { withoutBidi } from "@codeden/contracts";
import { type DenDocument, DOCUMENT, takeDocuments } from "../model/documents";
import type { DenLink } from "../model/engine";
import { BARE_ADDRESS, linkTarget } from "../model/links";

/** A reply as words, and where its links are in them. */
export interface PlainReply {
  text: string;
  /** In order; absent when there are none. */
  links?: DenLink[];
  /** In order; absent when there are none. `text` holds their places. */
  documents?: DenDocument[];
}

/** Around the words of a link while the marks are taken out: characters no text holds. */
const LINK_START = "\uE000";
const LINK_END = "\uE001";
/** `[words](address "title")`, `<address>`, and an address by itself. */
const LINKS = new RegExp(
  `!?\\[([^\\]\\n]*)\\]\\(([^)\\s]*)(?:\\s+"[^"\\n]*")?\\)|<(https?:\\/\\/[^>\\s]+)>|(${BARE_ADDRESS.source})`,
  "gi",
);

/**
 * The orchestrator writes Markdown; the worlds set words. This gives them the words: marks go,
 * links keep their words and their address, lists keep their lines, and what is in a fence becomes a
 * document. While a message is still arriving, only what can't change any more is given: whole
 * words, and a link once it is complete, so the text only ever grows.
 */
export function readReply(markdown: string, streaming = false): PlainReply {
  const { rest, documents } = takeDocuments(withoutBidi(markdown), streaming);
  // Nothing can change in front of a document any more.
  const isSettled = !streaming || rest.trimEnd().endsWith(DOCUMENT);
  const reply = wordsOf(isSettled ? rest.trimEnd() : settledPart(rest), streaming);
  return documents.length > 0 ? { ...reply, documents } : reply;
}

/** Only the words, for what is said without links. */
export const plainText = (markdown: string): string => wordsOf(withoutBidi(markdown)).text;

function wordsOf(markdown: string, streaming = false): PlainReply {
  const hrefs: string[] = [];
  const marked = markdown
    .replace(/[\uE000\uE001]/g, "")
    .replace(/\r\n?/g, "\n")
    // Code fences: the marks and the language go, the code stays.
    .replace(/^[ \t]*(```|~~~).*$/gm, "")
    .replace(LINKS, (whole, label?: string, address?: string, auto?: string, bare?: string) => {
      const href = address ?? auto ?? bare ?? "";
      const words = label ?? auto ?? bare ?? whole;
      if (!words || !linkTarget(href)) return words;
      hrefs.push(href);
      return `${LINK_START}${words}${LINK_END}`;
    })
    .replace(/^[ \t]{0,3}#{1,6}[ \t]+/gm, "")
    .replace(/^[ \t]{0,3}>[ \t]?/gm, "")
    .replace(/^[ \t]*[-*+][ \t]+/gm, "• ")
    .replace(/^[ \t]*([-*_][ \t]*){3,}$/gm, "")
    .replace(/\*\*|__|`+/g, "")
    // A single * or _ marks emphasis only at the edge of a word.
    .replace(/(^|[\s(])[*_](?=\S)/gm, "$1")
    .replace(/(\S)[*_](?=[\s).,;:!?]|$)/gm, "$1")
    .replace(/[ \t]+$/gm, "")
    .replace(/\n{3,}/g, "\n\n");
  return withRanges(streaming ? marked.trimStart() : marked.trim(), hrefs);
}

/** Takes the link marks out, and says where they were. */
function withRanges(marked: string, hrefs: readonly string[]): PlainReply {
  if (hrefs.length === 0) return { text: marked };
  const links: DenLink[] = [];
  let text = "";
  let start = 0;
  for (const part of marked.split(/([\uE000\uE001])/)) {
    if (part === LINK_START) start = text.length;
    else if (part === LINK_END) {
      const href = hrefs[links.length];
      if (href !== undefined) links.push({ start, end: text.length, href });
    } else text += part;
  }
  return { text, links };
}

/** The part of a message still being written that later words can't change. */
function settledPart(markdown: string): string {
  const end = Math.max(markdown.lastIndexOf(" "), markdown.lastIndexOf("\n"));
  const words = markdown.slice(0, Math.max(end, 0));
  // A bracket holds the words back until its link is complete, or its line shows it isn't one.
  const link = words.lastIndexOf("[");
  const rest = link < 0 ? "" : words.slice(link);
  const open = /^\[[^\]\n]*$|^\[[^\]\n]*\]\([^)\n]*$/.test(rest);
  return (
    (open ? words.slice(0, link) : words)
      .trimEnd()
      // The start of a line that may still become a list, a heading or a quote.
      .replace(/(^|\n)[ \t]*[-*+>#`~]+$/, "$1")
      .trimEnd()
  );
}
