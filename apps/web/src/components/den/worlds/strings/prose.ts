import { DOCUMENT } from "../../model/documents";
import type { DenMessage } from "../../model/engine";
import { linkedNodes } from "../../model/links";
import { DocumentBlocks } from "../../talk/document-block";

/**
 * The words said to you as they arrive. Their text is Markdown written by a model, and nobody
 * knows its end while it streams: this shows paragraphs, lists, bold and code as soon as they are
 * recognised, and hands back which words are new so that only those fade in.
 */
type Style = "plain" | "strong" | "code";
interface Word {
  text: string;
  style: Style;
  /** Where it stands in the message's text, for the links there. */
  start: number;
  end: number;
}
interface Block {
  kind: "text" | "item" | "code" | "document";
  words: Word[];
}

/** Marks a word as written right behind the one before it. */
const JOINED = "\u2060";
const INLINE = /\*\*(.+?)\*\*|`([^`]+)`/g;

/** The words of a line, or of the rest of it, which begins at `from` in the message. */
function wordsOf(line: string, from: number, all?: Style): Word[] {
  const words: Word[] = [];
  const add = (start: number, end: number, style: Style) => {
    for (const { 0: word, index } of line.slice(start, end).matchAll(/\S+/g)) {
      const text = word.replaceAll("**", "");
      const at = from + start + index;
      if (text) words.push({ text, style: all ?? style, start: at, end: at + word.length });
    }
  };
  let at = 0;
  for (const match of line.matchAll(INLINE)) {
    const [whole, strong, code] = match;
    const { index } = match;
    const before = line.slice(at, index);
    add(at, index, "plain");
    const added = words.length;
    at = index + whole.length;
    if (strong !== undefined) add(index + 2, at - 2, "strong");
    else if (code !== undefined)
      words.push({ text: code, style: "code", start: from + index + 1, end: from + at - 1 });
    // "(`code`)": what touches it belongs to the same word, without a space.
    const touching = before && !/\s$/.test(before) && added > 0 && added < words.length;
    if (touching) glue(words, added);
    const next = /^[^\s*`[]+/.exec(line.slice(at))?.[0];
    if (next && words.length) {
      const last = words.at(-1) as Word;
      const place = { start: from + at, end: from + at + next.length };
      if (last.style === "code") words.push({ text: JOINED + next, style: "plain", ...place });
      else {
        last.text += next;
        last.end = place.end;
      }
      at += next.length;
    }
  }
  add(at, line.length, "plain");
  return words;
}
function glue(words: Word[], index: number): void {
  const word = words[index];
  if (word) word.text = JOINED + word.text;
}

function blocksOf(text: string): Block[] {
  const blocks: Block[] = [];
  let open: Block | null = null;
  let fenced = false;
  let next = 0;
  for (const line of text.split("\n")) {
    const start = next;
    const end = start + line.length;
    next = end + 1;
    // The words of what is left of the line behind a mark at its beginning.
    const rest = (content = "", all?: Style) => wordsOf(content, end - content.length, all);
    if (line === DOCUMENT) {
      blocks.push({ kind: "document", words: [] });
      open = null;
      continue;
    }
    if (line.trimStart().startsWith("```")) {
      fenced = !fenced;
      open = null;
      continue;
    }
    if (fenced) {
      blocks.push({ kind: "code", words: [{ text: line || " ", style: "plain", start, end }] });
      continue;
    }
    const item = /^\s*(?:[-*•]|\d+[.)])\s+(.*)$/.exec(line);
    const heading = /^#{1,6}\s+(.*)$/.exec(line);
    if (!line.trim()) open = null;
    else if (item) {
      open = { kind: "item", words: rest(item[1]) };
      blocks.push(open);
    } else if (heading) {
      blocks.push({ kind: "text", words: rest(heading[1], "strong") });
      open = null;
    } else if (open) open.words.push(...rest(line));
    else {
      open = { kind: "text", words: rest(line) };
      blocks.push(open);
    }
  }
  return blocks.filter((block) => block.words.length || block.kind === "document");
}

/** Every line as it is written: nothing in it is a mark. */
function linesOf(text: string): Block[] {
  let next = 0;
  return text
    .split("\n")
    .map((line): Block => {
      const start = next;
      next += line.length + 1;
      const words = [...line.matchAll(/\S+/g)].map(({ 0: word, index }): Word => {
        const at = start + index;
        return { text: word, style: "plain", start: at, end: at + word.length };
      });
      return { kind: "text", words };
    })
    .filter((block) => block.words.length);
}

interface Drawn extends Word {
  element: HTMLElement;
}

export class Prose {
  private shown: { kind: Block["kind"]; element: HTMLElement; words: Drawn[] }[] = [];
  private readonly documents: DocumentBlocks;
  constructor(
    private readonly host: HTMLElement,
    private readonly openLink: (href: string) => void,
    onDocument: ConstructorParameters<typeof DocumentBlocks>[0],
  ) {
    this.documents = new DocumentBlocks(onDocument);
  }

  destroy(): void {
    this.documents.destroy();
  }

  /** Shows the message so far. Returns the elements of the words that are new. */
  update(message: DenMessage): HTMLElement[] {
    const added: HTMLElement[] = [];
    // Only a reply is written in Markdown; a question is shown as it is, every underscore of it.
    const { text, markdown } = message;
    const blocks = markdown === undefined ? linesOf(text) : blocksOf(text);
    this.documents.show(message.documents);
    let documents = 0;
    blocks.forEach((block, i) => {
      let shown = this.shown[i];
      if (shown && shown.kind !== block.kind) {
        this.cut(i);
        shown = undefined;
      }
      if (!shown) {
        const isDocument = block.kind === "document";
        const element = isDocument ? this.documents.at(documents) : document.createElement("div");
        shown = { kind: block.kind, element, words: [] };
        element.classList.add(block.kind);
        this.host.append(element);
        this.shown.push(shown);
        if (isDocument) added.push(element);
      }
      if (block.kind === "document") {
        documents++;
        return;
      }
      added.push(...this.write(shown, block.words, message));
    });
    this.cut(blocks.length);
    return added;
  }

  /** Forgets everything from block `from` on. */
  private cut(from: number): void {
    for (const { element } of this.shown.splice(from)) element.remove();
  }

  private write(
    block: { element: HTMLElement; words: Drawn[] },
    words: Word[],
    message: DenMessage,
  ): HTMLElement[] {
    const added: HTMLElement[] = [];
    words.forEach((word, i) => {
      const drawn = block.words[i];
      if (drawn && drawn.style === word.style) {
        if (drawn.text === word.text) return;
        drawn.text = word.text;
        this.set(drawn.element, word, message);
        return;
      }
      // A word that turned out to be bold or code: everything after it is written again.
      const again = drawn !== undefined;
      while (block.words.length > i) {
        const last = block.words.pop() as Drawn;
        last.element.previousSibling?.remove();
        last.element.remove();
      }
      const element = document.createElement(
        word.style === "strong" ? "strong" : word.style === "code" ? "code" : "span",
      );
      this.set(element, word, message);
      const space = word.text.startsWith(JOINED) || block.words.length === 0 ? "" : " ";
      block.element.append(space, element);
      block.words.push({ ...word, element });
      if (!again) added.push(element);
    });
    while (block.words.length > words.length) {
      const last = block.words.pop() as Drawn;
      last.element.previousSibling?.remove();
      last.element.remove();
    }
    return added;
  }

  private set(element: HTMLElement, word: Word, message: DenMessage): void {
    const nodes = linkedNodes(message, this.openLink, word.start, word.end);
    if (nodes.some((node) => node instanceof HTMLAnchorElement)) element.replaceChildren(...nodes);
    else element.textContent = word.text;
  }
}
