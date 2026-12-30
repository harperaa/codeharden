import type { DenNeed, DenOption } from "../../../model/engine";
import { AnswerSet } from "../../../talk/answer-set";
import { make } from "../page";

export interface AskOptions {
  /** Settles the need with one of its options. Rejects when that did not work. */
  choose(optionId: string): Promise<void>;
  /** It did not work: say why, where the person is looking. */
  failed(reason: unknown): void;
}

/**
 * The answers to something that waits on the person: real buttons right under the question, and
 * above them what helps to decide. Of an approval that is what is being approved: word for word.
 */
export class Ask {
  readonly element = make("div", "options");
  private readonly detail = make("p", "detail");
  private readonly answers: AnswerSet;
  private isShown = false;

  constructor(
    public need: DenNeed,
    private readonly options: AskOptions,
  ) {
    const { element, detail } = this;
    element.setAttribute("role", "group");
    element.append(detail);
    this.answers = new AnswerSet({
      group: element,
      draw,
      choose: (_, option) => options.choose(option.id).catch((reason) => options.failed(reason)),
    });
    this.update(need);
  }

  /** The same question, as it is now: it can have got other answers. */
  update(need: DenNeed): void {
    this.need = need;
    const { element, detail } = this;
    element.setAttribute("aria-label", need.kind === "stop" ? "How to stop" : "Your answer");
    const text = need.detail ?? "";
    if (detail.textContent !== text) detail.textContent = text;
    detail.hidden = !text;
    detail.id = `need-${need.id}`;
    detail.className = need.kind === "approval" ? "detail exact" : "detail";
    // Options that explain themselves need a line each.
    element.classList.toggle(
      "explained",
      need.options.some((option) => option.hint),
    );
    this.answers.show(need, text ? detail : null);
    if (this.answers.text) detail.after(this.answers.text.more);
  }

  get isUnread(): boolean {
    return this.answers.text?.isRead === false;
  }

  show(): void {
    if (this.isShown) return;
    this.isShown = true;
    this.element.classList.add("on");
    this.answers.appear();
  }

  focus(): void {
    this.answers.focus();
  }

  /** How much taller the exchange would be with all of what is being approved; null without. */
  get missing(): number | null {
    const { text } = this.answers;
    return text ? text.wanted - text.element.offsetHeight : null;
  }
  /** Gives what is being approved the room that everything else in the exchange leaves. */
  fit(exchange: HTMLElement, height: number): void {
    const { text } = this.answers;
    text?.fit(height - (exchange.offsetHeight - text.element.offsetHeight));
  }

  /** It is settled: the answers go. */
  close(): void {
    this.element.classList.remove("on");
    this.element.inert = true;
    // They fade first.
    setTimeout(() => this.answers.clear(), 700);
  }

  /** The approval, while there is more of it than shows. */
  get reading(): HTMLElement | null {
    return this.answers.text?.element ?? null;
  }
  /** It is at the still point again: its answers weren't under anybody's finger until now. */
  appear(): void {
    if (this.isShown) this.answers.appear();
  }
  destroy(): void {
    this.answers.clear();
  }

  /** What was chosen, where the answers were. */
  showAnswer(answer: string): void {
    this.answers.clear();
    this.element.replaceChildren(make("p", "chosen", answer));
    this.element.classList.add("on");
    this.element.inert = false;
    for (const name of ["role", "aria-label", "aria-busy", "tabindex"])
      this.element.removeAttribute(name);
  }
}

function draw({ label, hint, primary }: DenOption): HTMLButtonElement {
  const button = make("button", primary ? "option primary" : "option");
  button.append(make("span", "", label));
  if (hint) button.append(make("small", "", hint));
  return button;
}
