import type { DenNeed, DenOption } from "../../../model/engine";
import { AnswerSet } from "../../../talk/answer-set";
import { make } from "./dom";

/**
 * What a question needs besides its words: what helps to decide it, and real buttons to answer.
 * An approval always shows exactly what it allows, every character of it, whatever was said.
 */
export class Asking {
  private readonly detail = make("p", "detail");
  private readonly options = make("div", "options");
  private readonly answers: AnswerSet;

  constructor(choose: (need: DenNeed, option: DenOption) => Promise<void>) {
    this.options.setAttribute("role", "group");
    this.options.setAttribute("aria-label", "Your answer");
    this.answers = new AnswerSet({ group: this.options, draw, choose });
  }

  /** `said`: the words that asked it. */
  show(need: DenNeed, said: string): void {
    const { detail, options } = this;
    const isExact = need.kind === "approval";
    const text = need.detail && (isExact || !said.includes(need.detail)) ? need.detail : "";
    if (detail.textContent !== text) detail.textContent = text;
    detail.hidden = !text;
    detail.className = isExact ? "detail exact" : "detail";
    detail.id = `need-${need.id}`;
    options.classList.toggle(
      "explained",
      need.options.some((option) => option.hint),
    );
    if (text) options.setAttribute("aria-describedby", detail.id);
    else options.removeAttribute("aria-describedby");
    this.answers.show(need, text ? detail : null);
    if (this.answers.text) detail.after(this.answers.text.more);
  }

  get isUnread(): boolean {
    return this.answers.text?.isRead === false;
  }

  /** In their order on the page: nobody reaches the buttons without passing what they allow. */
  get elements(): HTMLElement[] {
    const { text } = this.answers;
    return [this.detail, ...(text ? [text.more] : []), this.options];
  }

  /** What is being approved gets all the room that the question and its answers leave. */
  fit(whole: HTMLElement, height: number): void {
    const { text } = this.answers;
    if (text) text.fit(height - (whole.offsetHeight - text.element.offsetHeight) - 6);
  }

  /** The approval, while there is more of it than shows. */
  get reading(): HTMLElement | null {
    return this.answers.text?.element ?? null;
  }

  remove(): void {
    for (const element of this.elements) element.remove();
    this.answers.clear();
  }
}

function draw({ label, hint, primary }: DenOption): HTMLButtonElement {
  const button = make("button", primary ? "primary" : "");
  button.append(make("span", "", label));
  if (hint) button.append(make("small", "", hint));
  return button;
}
