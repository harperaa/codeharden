import type { DenEngine, DenNeed } from "../../model/engine";
import { MessageField } from "../../talk/message-field";
import { showNotice } from "../../talk/notice";
import { make } from "./dom";

const TALLEST = 150;

export interface ComposerOptions {
  engine: DenEngine;
  question: () => DenNeed | null;
  isUnread: () => boolean;
  reading: () => HTMLElement | null;
  leafs: (isBack: boolean) => void;
  /** The field became taller or shorter, or something is said next to it. */
  onChange: () => void;
  /** The draft answers a question, or goes to the orchestrator again. */
  onAnswering: () => void;
  /** A key was pressed on the line, this many pixels from its left. */
  onType: (x: number) => void;
}

/** The line you write on. What you send goes to the orchestrator, or answers its question. */
export class Composer {
  readonly element = make("form", "say");
  readonly field = make("textarea", "field", {
    rows: "1",
    enterkeyhint: "send",
    autocomplete: "off",
    spellcheck: "true",
  });
  readonly notice = make("p", "notice", { role: "alert" });
  private readonly send = make("button", "send", { type: "submit" });
  private readonly talk: MessageField;
  private wasAnswering = false;

  constructor(private readonly given: ComposerOptions) {
    const { element, field } = this;
    this.send.textContent = "Send";
    element.append(field, this.send);
    this.talk = new MessageField({
      engine: given.engine,
      field,
      question: given.question,
      isUnread: given.isUnread,
      reading: given.reading,
      leafs: given.leafs,
      hint: "Ask for anything",
      changed: () => this.follow(),
      leaves: () => {
        // The words move up into the conversation: nothing may stand in their place meanwhile.
        element.classList.add("sent");
        setTimeout(() => element.classList.remove("sent"), 420);
      },
      tell: (notice) => {
        showNotice(this.notice, notice);
        given.onChange();
      },
    });
    field.addEventListener("input", () => given.onType(this.caret()));
    element.addEventListener("submit", (event) => {
      event.preventDefault();
      void this.talk.send();
    });
    this.follow();
  }

  destroy(): void {
    this.talk.destroy();
  }

  focus(): void {
    this.talk.focus();
  }

  get isAnswering(): boolean {
    return this.talk.answering !== null;
  }
  /** Another question is on screen, or none. */
  look(): void {
    this.talk.look();
    this.follow();
  }

  private follow(): void {
    this.fit();
    if (this.isAnswering === this.wasAnswering) return;
    this.wasAnswering = this.isAnswering;
    this.element.classList.toggle("answering", this.isAnswering);
    this.given.onAnswering();
  }

  /** The field is as tall as its text, up to a few lines. */
  fit(): void {
    const { field } = this;
    const before = field.offsetHeight;
    field.style.height = "auto";
    const height = Math.min(field.scrollHeight, TALLEST);
    field.style.height = `${height}px`;
    field.style.overflowY = field.scrollHeight > TALLEST + 2 ? "auto" : "hidden";
    this.send.hidden = field.value.trim() === "";
    if (height !== before) this.given.onChange();
  }

  private caret(): number {
    const { left, width } = this.field.getBoundingClientRect();
    const origin = this.element.closest("[data-world]")?.getBoundingClientRect().left ?? 0;
    const size = Number.parseFloat(getComputedStyle(this.field).fontSize);
    return left - origin + Math.min(width, 8 + this.field.selectionEnd * size * 0.44);
  }

  say(message: string): void {
    this.talk.say({ text: message });
  }
}
