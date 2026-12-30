import { DOCUMENT, takeDocuments } from "../../../model/documents";
import type { DenMessage } from "../../../model/engine";
import { BARE_ADDRESS, linkElement, linkedNodes, linkTarget } from "../../../model/links";

/**
 * A finished message as elements. Of Markdown only the little that is used here is set as such:
 * paragraphs, lists, bold, code and links. Everything else stays the text it is, and nothing is
 * ever read as HTML.
 */
const INLINE = new RegExp(
  `(\\*\\*[^*]+\\*\\*|\`[^\`]+\`|\\[[^\\]]+\\]\\([^)\\s]+\\)|${BARE_ADDRESS.source})`,
);

type OpenLink = (href: string) => void;

function inline(parent: HTMLElement, text: string, open: OpenLink): void {
  for (const part of text.split(INLINE)) {
    if (!part) continue;
    const bold = /^\*\*(.+)\*\*$/.exec(part)?.[1];
    const code = /^`(.+)`$/.exec(part)?.[1];
    const [, words, address] = /^\[(.+)\]\((.+)\)$/.exec(part) ?? [];
    const href = address ?? (INLINE.test(part) && !bold && !code ? part : undefined);
    if (bold ?? code) {
      const element = document.createElement(bold ? "strong" : "code");
      element.textContent = bold ?? code ?? "";
      parent.append(element);
    } else if (href && linkTarget(href)) parent.append(linkElement(words ?? part, href, open));
    else parent.append(words ?? part);
  }
}

const HEADING = /^\s*#{1,6}\s+(.*?)\s*#*$/;
const ITEM = /^\s*(?:[-*•]|(\d+)[.)])\s+(.*)$/;

/** `block` gives the block of the document at an index, which stands between the words. */
export function prose(
  message: DenMessage,
  open: OpenLink,
  block: (index: number) => HTMLElement,
): HTMLElement[] {
  if (!message.markdown) {
    const paragraph = document.createElement("p");
    paragraph.append(...linkedNodes(message, open));
    return [paragraph];
  }
  const elements: HTMLElement[] = [];
  /** The paragraph or the item that the next line goes on with. */
  let lines: { element: HTMLElement; text: string[] } | null = null;
  let documents = 0;
  const finish = () => {
    if (lines)
      inline(lines.element, lines.text.join(lines.element.matches("li") ? " " : "\n"), open);
    lines = null;
  };
  const begin = (element: HTMLElement, text: string) => {
    finish();
    lines = { element, text: [text] };
  };
  for (const line of takeDocuments(message.markdown).rest.split("\n")) {
    const heading = HEADING.exec(line)?.[1];
    const [, number, item] = ITEM.exec(line) ?? [];
    if (!line.trim()) finish();
    else if (line === DOCUMENT) {
      finish();
      elements.push(block(documents++));
    } else if (heading) {
      const element = document.createElement("p");
      element.className = "heading";
      begin(element, heading);
      finish();
      elements.push(element);
    } else if (item !== undefined) {
      const tag = number ? "OL" : "UL";
      let list = elements.at(-1);
      if (list?.tagName !== tag) {
        list = document.createElement(tag);
        if (list instanceof HTMLOListElement) list.start = Number(number);
        elements.push(list);
      }
      const row = document.createElement("li");
      list.append(row);
      begin(row, item);
    } else if (lines) (lines as { text: string[] }).text.push(line.trim());
    else {
      const element = document.createElement("p");
      elements.push(element);
      begin(element, line.trim());
    }
  }
  finish();
  return elements;
}
