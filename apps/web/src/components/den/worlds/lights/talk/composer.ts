import type { DenEngine, DenNeed } from "../../../model/engine";
import { MessageField } from "../../../talk/message-field";
import type { Notice } from "../../../talk/notice";
import type { Cleanup } from "./dom";
import { make } from "./dom";

/** The caret stops blinking when nobody has written for this long. */
const CALM_MS = 9000;

/**
 * The message field: no box, only a caret, which is the one light in the hall that is always
 * yours. The browser's own caret is a hairline, so this one is drawn where that one would be.
 */
export class Composer {
  readonly form = make("form", "composer");
  private readonly field = make("textarea");
  private readonly mirror = make("div", "mirror");
  private readonly caret = make("i", "caret");
  private readonly talk: MessageField;
  private calm: ReturnType<typeof setTimeout> | undefined;

  constructor(
    engine: DenEngine,
    on: {
      question: () => DenNeed | null;
      isUnread: () => boolean;
      reading: () => HTMLElement | null;
      leafs: () => void;
      /** Whether somebody can type here at all; not in a picture of this world. */
      typing: boolean;
      sent: () => void;
      tell: (notice: Notice | null) => void;
    },
    cleanup: Cleanup,
  ) {
    const { form, field, mirror, caret } = this;
    field.rows = 1;
    field.autocomplete = "off";
    field.spellcheck = false;
    field.enterKeyHint = "send";
    mirror.setAttribute("aria-hidden", "true");
    caret.setAttribute("aria-hidden", "true");
    const send = make("button", "send", "Send");
    send.type = "submit";
    const box = make("div", "field");
    box.append(mirror, field, caret);
    form.append(box, send);
    this.talk = new MessageField({
      engine,
      field,
      question: on.question,
      isUnread: on.isUnread,
      reading: on.reading,
      leafs: on.leafs,
      hint: "Ask for anything",
      keys: on.typing,
      changed: () => this.drawCaret(),
      leaves: on.sent,
      tell: on.tell,
    });
    form.addEventListener("submit", (event) => {
      event.preventDefault();
      void this.talk.send();
    });
    for (const type of ["focus", "blur"] as const)
      field.addEventListener(type, () => this.drawCaret());
    cleanup.listen(document, "selectionchange", () => {
      if (document.activeElement === field) this.drawCaret();
    });
    const sizes = new ResizeObserver(() => this.drawCaret());
    sizes.observe(box);
    cleanup.add(() => {
      this.talk.destroy();
      sizes.disconnect();
      clearTimeout(this.calm);
    });
  }

  /** The question on screen may be another one. */
  look(): void {
    this.talk.look();
  }
  /** Says why something didn't work; `quiet` once that has been read. */
  say(text: string): void {
    this.talk.say({ text });
  }
  quiet(): void {
    this.talk.quiet();
  }

  /** Puts the caret where the text cursor is, and gives the field the height of its text. */
  private drawCaret(): void {
    const { field, mirror, caret, form } = this;
    const at = field.selectionEnd ?? field.value.length;
    const mark = make("i");
    // The last character gives an empty last line its height.
    mirror.replaceChildren(field.value.slice(0, at), mark, `${field.value.slice(at)}\u200b`);
    field.style.height = `${mirror.offsetHeight}px`;
    caret.style.transform = `translate(${mark.offsetLeft}px, ${mark.offsetTop - field.scrollTop}px)`;
    form.dataset.written = String(field.value.trim() !== "");
    form.dataset.focused = String(document.activeElement === field);
    caret.classList.remove("calm");
    void caret.offsetWidth; // starts the blink again from lit
    clearTimeout(this.calm);
    this.calm = setTimeout(() => caret.classList.add("calm"), CALM_MS);
  }

  focus(): void {
    this.talk.focus();
    this.drawCaret();
  }
}
