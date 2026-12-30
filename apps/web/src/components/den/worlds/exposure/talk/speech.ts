import type { DenMessage } from "../../../model/engine";
import { linkedNodes } from "../../../model/links";
import { DocumentBlocks } from "../../../talk/document-block";
import type { Word } from "./prose";
import { rawWordsOf, settledPart, wordsOf } from "./prose";

/** With no more text for this long, what has arrived of a line is shown although it isn't full. */
const PATIENCE_MS = 450;
/** From these lengths on it is set smaller, and then as a letter instead of something said. */
const SMALLER_FROM = 240;
const LETTER_FROM = 520;

export interface SpeechOptions {
  /** Turns "#164" into a way to its arc, when there is one. */
  numberButton(number: number): HTMLButtonElement | null;
  openLink(href: string): void;
  /** The element grew or shrank by a line or more. */
  resized(): void;
  /** Somebody opened or closed a document in it: what they look at stays where it is. */
  toggled(): void;
}

/**
 * What is said to the person. Words develop like a print in its tray, a whole line at a time: a line
 * is laid out unseen as its words arrive and appears once it is full, so centred text never jumps and
 * nothing depends on how the message will end.
 */
export class Speech {
  readonly element = document.createElement("div");
  private readonly spans: { element: HTMLElement; shown: boolean }[] = [];
  private block: { element: HTMLElement; number: number } | null = null;
  private patience: ReturnType<typeof setTimeout> | undefined;
  private height = 0;
  private streaming = true;
  private readonly documents: DocumentBlocks;
  private documentsShown = 0;

  constructor(private readonly options: SpeechOptions) {
    this.documents = new DocumentBlocks({
      resized: () => this.measure(),
      toggled: () => {
        this.height = this.element.offsetHeight;
        options.toggled();
      },
    });
    this.element.className = "den";
    this.element.dataset.size = "spoken";
  }

  /** Shows what there is of the message. `at once`: it was already said, nothing develops. */
  update(message: DenMessage, atOnce = false): void {
    const { text, streaming } = message;
    this.streaming = streaming;
    this.element.classList.toggle("still", atOnce);
    // Only a reply is written in Markdown. A question, and what CodeDen says itself, is shown as
    // it is: `read__all__keys` is a name.
    const isReply = message.markdown !== undefined;
    const settled = streaming ? settledPart(text, isReply) : text;
    const words = isReply ? wordsOf(settled) : rawWordsOf(settled);
    this.element.dataset.size = this.sizeFor(words, text.length);
    this.documents.show(message.documents);
    for (const word of words.slice(this.spans.length)) this.add(word, message);
    clearTimeout(this.patience);
    if (streaming) {
      this.showFullLines();
      this.patience = setTimeout(() => this.show(this.spans.length), PATIENCE_MS);
    } else {
      this.show(this.spans.length);
    }
    this.measure();
  }

  destroy(): void {
    clearTimeout(this.patience);
    this.documents.destroy();
  }

  private sizeFor(words: Word[], length: number): string {
    const isList = words.some(({ kind }) => kind === "item" || kind === "code");
    const before = this.element.dataset.size;
    if (length > LETTER_FROM || isList || before === "letter") return "letter";
    return length > SMALLER_FROM || before === "smaller" ? "smaller" : "spoken";
  }

  private add(word: Word, message: DenMessage): void {
    if (word.kind === "document") {
      const element = this.documents.at(this.documentsShown++);
      element.classList.add("word");
      this.element.append(element);
      this.block = null;
      this.spans.push({ element, shown: false });
      return;
    }
    if (this.block?.number !== word.block) this.block = this.newBlock(word);
    const { element } = this.block;
    if (word.newLine) element.append(document.createElement("br"));
    else if (!word.joined && element.lastChild) element.append(" ");
    const span = document.createElement("span");
    span.className = "word";
    if (word.strong) span.classList.add("strong");
    if (word.code) span.classList.add("code");
    span.append(...this.contentOf(word, message));
    element.append(span);
    this.spans.push({ element: span, shown: false });
  }

  private newBlock(word: Word): { element: HTMLElement; number: number } {
    const element = document.createElement(word.kind === "code" ? "pre" : "p");
    if (word.kind === "item") {
      element.className = "item";
      const marker = document.createElement("span");
      marker.className = "marker";
      marker.textContent = word.marker ?? "•";
      element.append(marker);
    }
    this.element.append(element);
    return { element, number: word.block };
  }

  private contentOf(word: Word, message: DenMessage): (Node | string)[] {
    const nodes = linkedNodes(message, this.options.openLink, word.start, word.end);
    if (nodes.some((node) => node instanceof HTMLAnchorElement)) return nodes;
    const number = word.code ? null : /^(\(?)#(\d+)(.*)$/.exec(word.text);
    const button = number ? this.options.numberButton(Number(number[2])) : null;
    return number && button ? [number[1] ?? "", button, number[3] ?? ""] : [word.text];
  }

  /** A line is full once a word stands on the next one. */
  private showFullLines(): void {
    const last = this.spans.at(-1)?.element.offsetTop ?? 0;
    const open = this.spans.findIndex(({ element }) => element.offsetTop >= last - 2);
    this.show(open);
  }

  private show(upTo: number): void {
    let place = 0;
    for (const span of this.spans.slice(0, upTo)) {
      if (span.shown) continue;
      span.shown = true;
      span.element.style.transitionDelay = `${Math.min(place, 14) * 24}ms`;
      span.element.classList.add("on");
      place++;
    }
  }

  private measure(): void {
    const height = this.element.offsetHeight;
    if (height === this.height) return;
    this.height = height;
    this.options.resized();
  }

  get done(): boolean {
    return !this.streaming;
  }
}
