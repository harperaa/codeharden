import type { DenEngine, DenNeed } from "../../../model/engine";
import { MessageField } from "../../../talk/message-field";
import { type Notice, showNotice } from "../../../talk/notice";
import type { Page } from "../page";

const LOST = "No connection to the server. What you see may be out of date.";

export interface ComposerOptions {
  engine: DenEngine;
  page: Page;
  question(): DenNeed | null;
  isUnread(): boolean;
  reading(): HTMLElement | null;
  leafs(isBack: boolean): void;
  /** Somebody is writing. */
  writing(): void;
  /** What is said over the line takes more room now, or less. */
  resized(): void;
}

/** Your line: a caret on the ground, and what you write on it. */
export class Composer {
  private readonly talk: MessageField;
  private notice: Notice | null = null;
  private readonly offConnection: () => void;

  constructor(private readonly options: ComposerOptions) {
    const { engine, page } = options;
    const { field, form } = page;
    this.talk = new MessageField({
      engine,
      field,
      question: options.question,
      isUnread: options.isUnread,
      reading: options.reading,
      leafs: options.leafs,
      hint: "Say what you need",
      changed: () => {
        this.fit();
        if (!this.isEmpty) options.writing();
      },
      tell: (notice) => this.tell(notice),
    });
    form.addEventListener("submit", (event) => {
      event.preventDefault();
      void this.talk.send();
    });
    let { offline } = engine.state;
    this.offConnection = engine.subscribe(() => {
      if (offline === engine.state.offline) return;
      offline = engine.state.offline;
      this.tell(this.notice);
    });
    this.tell(null);
    this.fit();
  }

  destroy(): void {
    this.talk.destroy();
    this.offConnection();
  }

  focus(): void {
    this.talk.focus();
  }

  get isEmpty(): boolean {
    return !this.options.page.field.value.trim();
  }

  /** The question on screen may be another one. */
  look(): void {
    this.talk.look();
    this.fit();
  }

  /** Says what went wrong, right where you write. */
  say(text: string): void {
    this.talk.say({ text });
  }

  /** Without anything to say about your line, it says when the connection is gone. */
  private tell(notice: Notice | null): void {
    const wasLong = this.notice?.stays;
    this.notice = notice;
    const { page, engine, resized } = this.options;
    const shown = notice ?? (engine.state.offline ? { text: LOST } : null);
    showNotice(page.notice, shown);
    page.notice.classList.toggle("on", shown !== null);
    if (wasLong !== notice?.stays) resized();
  }

  private fit(): void {
    const { field, form, send } = this.options.page;
    send.hidden = this.isEmpty;
    form.classList.toggle("empty", field.value === "");
    form.classList.toggle("bare", field.placeholder === "");
    if (CSS.supports("field-sizing", "content")) return;
    field.style.height = "auto";
    field.style.height = `${field.scrollHeight}px`;
  }
}
