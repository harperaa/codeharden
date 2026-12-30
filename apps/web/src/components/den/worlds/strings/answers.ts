import type { DenEngine, DenNeed, DenOption } from "../../model/engine";
import { troubleText } from "../../model/trouble";
import { AnswerSet } from "../../talk/answer-set";
import type { Conversation } from "./conversation";
import { make } from "./dom";

/** From this many letters on, options stand below each other. */
const LONG_LABEL = 30;

export interface AnswersOptions {
  engine: DenEngine;
  conversation: Conversation;
  /** An answer didn't go through. */
  onFailed: (message: string) => void;
  /** The question changed, came or went. */
  onChange: (need: DenNeed | null) => void;
  /** The height there is for the question and its answers, in CSS pixels. */
  room: () => number;
  /** The same for the words of the conversation above them. */
  roomAbove: () => number;
  /** What has to be read needs more than that, or no longer does. */
  onTall: (isTall: boolean) => void;
}

/** The question in front of the person, with its answers: always on screen until it is settled. */
export class Answers {
  readonly element = make("div", "asked", { role: "group", hidden: "" });
  need: DenNeed | null = null;
  private readonly question = make("p", "question");
  private readonly detail = make("p", "detail");
  private readonly options = make("div", "options");
  private readonly answers: AnswerSet;
  private focusNext = false;

  constructor(private readonly given: AnswersOptions) {
    this.element.append(this.question, this.detail, this.options);
    this.answers = new AnswerSet({
      group: this.options,
      draw,
      choose: (need, option) => this.choose(need, option),
    });
  }

  /** The answers take the focus as soon as they appear: the person just asked for them. */
  expectFocus(): void {
    this.focusNext = true;
    this.focusFirst();
  }
  private focusFirst(): void {
    if (!this.focusNext || !this.need) return;
    this.focusNext = false;
    this.answers.focus();
  }

  /** Whether what would be approved hasn't been read to its end. */
  get isUnread(): boolean {
    return this.answers.text?.isRead === false;
  }

  /** The approval, while there is more of it than shows. */
  get reading(): HTMLElement | null {
    return this.answers.text?.element ?? null;
  }

  /** The first answer: where the string that asks reaches to. */
  first(): Element | null {
    return this.element.hidden ? null : this.options.firstElementChild;
  }
  lines(): DOMRect[] {
    if (this.element.hidden) return [];
    const parts = [this.question, this.detail, ...this.options.children];
    return parts.map((part) => part.getBoundingClientRect()).filter((rect) => rect.width > 1);
  }

  refresh(): void {
    const { conversation, onChange } = this.given;
    const open = conversation.openQuestion();
    const before = this.need;
    this.need = open?.need ?? null;
    this.element.hidden = !open;
    if (before?.id !== this.need?.id) this.given.onTall(false);
    let isNew = false;
    if (open) {
      const { need, message } = open;
      const { question, detail } = this;
      // Only what the conversation doesn't already show right above.
      const said = conversation.isShowing(message.id) && (message.text || message.streaming);
      write(question, said ? "" : need.question);
      // What is being approved is always there, word for word.
      const isExact = need.kind === "approval";
      if (!isExact) detail.classList.remove("close");
      const told = !isExact && said && need.detail && message.text.includes(need.detail);
      write(detail, told ? "" : (need.detail ?? ""));
      detail.classList.toggle("exact", isExact);
      detail.id = `need-${need.id}`;
      question.hidden = !question.textContent;
      detail.hidden = !detail.textContent;
      this.element.setAttribute("aria-label", need.question);
      const long = need.options.some((o) => o.label.length > LONG_LABEL || o.hint);
      this.options.classList.toggle("stacked", long);
      isNew = this.answers.show(need, detail.hidden ? null : detail);
      if (this.answers.text) detail.after(this.answers.text.more);
      this.fit();
    } else if (before) this.answers.clear();
    // Every snapshot brings the same question as another object.
    if (isNew || before?.id !== this.need?.id) onChange(this.need);
    this.focusFirst();
  }

  /** What has to be read gets all the room above the line that everything else leaves. */
  fit(): void {
    const { text } = this.answers;
    if (this.element.hidden) return;
    if (!text) {
      this.fitWords();
      return;
    }
    const { given, element, detail } = this;
    const others = () => element.offsetHeight - text.element.offsetHeight;
    const isShort = () => text.wanted > given.room() - others();
    // Set smaller when it is long, and if that isn't enough it moves the line further down.
    detail.classList.remove("close");
    if (isShort()) detail.classList.add("close");
    if (isShort()) given.onTall(true);
    text.fit(given.room() - others());
  }

  /** A question in the conversation's own words is seen whole, from its first line to its answers. */
  private fitWords(): void {
    const { conversation, roomAbove, onTall } = this.given;
    const open = conversation.openQuestion();
    if (!open || !conversation.isShowing(open.message.id)) return;
    const { id } = open.message;
    const isShort = () => conversation.heightOf(id) > roomAbove();
    conversation.setSmaller(id, false);
    if (isShort()) conversation.setSmaller(id, true);
    if (isShort()) onTall(true);
    conversation.arrange(false);
  }

  private async choose(need: DenNeed, option: DenOption): Promise<void> {
    const { engine, onFailed } = this.given;
    try {
      await engine.choose(need.id, option.id);
    } catch (reason) {
      const what =
        need.kind === "stop"
          ? "The factory didn't get that. Please try once more."
          : "That answer didn't go through. Please try once more.";
      onFailed(troubleText(what, reason));
    }
  }
}

function write(element: HTMLElement, text: string): void {
  if (element.textContent !== text) element.textContent = text;
}

function draw(option: DenOption): HTMLButtonElement {
  const button = make("button", option.primary ? "primary" : "");
  const label = make("span", "name");
  label.textContent = option.label;
  button.append(label);
  if (option.hint) {
    const hint = make("span", "hint");
    hint.textContent = option.hint;
    button.append(" ", hint);
  }
  return button;
}
