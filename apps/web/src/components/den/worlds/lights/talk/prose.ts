import type { DenMessage } from "../../../model/engine";
import { BARE_ADDRESS, linkElement, linkedNodes, linkTarget } from "../../../model/links";

/**
 * A finished message as elements. Of Markdown only the little an orchestrator uses is set as such:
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

export function prose(message: DenMessage, open: OpenLink): HTMLElement[] {
  if (!message.markdown) {
    const paragraph = document.createElement("p");
    paragraph.append(...linkedNodes(message, open));
    return [paragraph];
  }
  const blocks = message.markdown
    .replace(/\r/g, "")
    .split(/\n{2,}/)
    .map((block) => block.trim())
    .filter(Boolean);
  return blocks.map((block) => {
    const lines = block.split("\n");
    const items = lines.map((line) => /^\s*(?:[-*•]|\d+[.)])\s+(.*)$/.exec(line)?.[1]);
    if (items.every((item) => item !== undefined)) {
      const listElement = document.createElement("ul");
      for (const item of items) {
        const row = document.createElement("li");
        inline(row, item, open);
        listElement.append(row);
      }
      return listElement;
    }
    const paragraph = document.createElement("p");
    inline(paragraph, lines.map((line) => line.replace(/^#{1,6}\s+/, "")).join("\n"), open);
    return paragraph;
  });
}
