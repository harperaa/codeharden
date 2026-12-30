import type { DenEngine, DenNeed } from "../../model/engine";
import { MessageField } from "../../talk/message-field";
import type { Notice } from "../../talk/notice";
import type { Draft } from "./director";

/**
 * Your side of the conversation: a real text field that nobody sees, because what it holds is the
 * page. When a draft outgrows the page the field itself is shown (`data-page="field"`).
 */
export interface VoiceOptions {
  engine: DenEngine;
  field: HTMLTextAreaElement;
  question(): DenNeed | null;
  isStopAway(): boolean;
  isUnread(): boolean;
  reading(): HTMLElement | null;
  write(draft: Draft): void;
  /** What was written is on its way; or it came back. */
  leaves(text: string): void;
  returned(): void;
  tell(notice: Notice | null): void;
  signal: AbortSignal;
}

export class Voice {
  private readonly talk: MessageField;

  constructor(private readonly options: VoiceOptions) {
    const { field, signal } = options;
    this.talk = new MessageField({
      ...options,
      hint: null,
      keys: false,
      changed: () => this.write(),
    });
    document.addEventListener(
      "selectionchange",
      () => {
        if (document.activeElement === field && field.value) this.write();
      },
      { signal },
    );
    signal.addEventListener("abort", () => this.talk.destroy());
  }

  get text(): string {
    return this.options.field.value;
  }
  /** The question that what is written, or written next, settles. */
  get answering(): DenNeed | null {
    return this.talk.answering;
  }
  focus(): void {
    this.talk.focus();
  }
  /** The question on the page may be another one. */
  look(): void {
    this.talk.look();
  }
  say(notice: Notice | null): void {
    this.talk.say(notice);
  }
  clear(): void {
    this.talk.clear();
  }
  /** What went wrong has been read. */
  quiet(): void {
    this.talk.quiet();
  }
  /** What is half written makes room for a question, until it is brought back. */
  putAway(): void {
    this.talk.putAway();
  }
  bringBack(): void {
    this.talk.bringBack();
  }
  /** Moves the caret, as a click in a text would. */
  place(offset: number): void {
    const { field } = this.options;
    this.focus();
    field.setSelectionRange(offset, offset);
    this.write();
  }

  private write(): void {
    const {
      selectionStart: from,
      selectionEnd: to,
      selectionDirection,
      value,
    } = this.options.field;
    this.options.write({
      text: value,
      caret: selectionDirection === "backward" ? from : to,
      selection: from === to ? null : [from, to],
      to: this.talk.to?.id ?? null,
    });
  }
}
