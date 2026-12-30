import { answersKey, isApproval, isHarmless } from "../model/answer-guard";
import type { DenNeed, DenOption } from "../model/engine";
import { guardPresses, type PressGuard } from "./guard-presses";
import { ReadThrough } from "./read-through";

export interface AnswerSetOptions {
  /** Where the answers stand; `aria-busy` while one is on its way. */
  group: HTMLElement;
  /** Draws one the way the world does. Everything else about it is done here. */
  draw: (option: DenOption) => HTMLButtonElement;
  /** Settles the need. The world says what went wrong, if it does. */
  choose: (need: DenNeed, option: DenOption) => Promise<void>;
  /** What a need would approve has been read to its end. */
  read?: (need: DenNeed) => void;
}

/** Every set there is, so that one that goes can tell the others that they moved. */
const all = new Set<AnswerSet>();

/**
 * The answers to a question, in every world: drawn again only when they are other ones, so the
 * keyboard never loses its place; safe from a press meant for the question before; and for an
 * approval, only once what it allows can have been read.
 */
export class AnswerSet {
  need: DenNeed | null = null;
  /** What has to be read before a yes, if there is anything. */
  text: ReadThrough | null = null;
  private key = "";
  private buttons: { option: DenOption; element: HTMLButtonElement }[] = [];
  /** The needs an answer is on its way for. The answers to another one have nothing to wait for. */
  private readonly underway = new Set<string>();
  private readonly presses: PressGuard;

  constructor(private readonly given: AnswerSetOptions) {
    const { group } = given;
    group.tabIndex = -1;
    group.setAttribute("role", "group");
    if (!group.ariaLabel) group.ariaLabel = "Your answer";
    this.presses = guardPresses(group, {
      isAnswer: (button) => this.optionOf(button) !== undefined,
      holds: (button) => this.isHeld(this.optionOf(button)),
      held: () => this.text?.element.focus(),
    });
  }

  /** `detail`: the element with what helps to decide. Says whether the answers were drawn anew. */
  show(need: DenNeed, detail: HTMLElement | null = null): boolean {
    const key = answersKey(need);
    const isSame = this.need?.id === need.id;
    this.need = need;
    all.add(this);
    const toRead = isApproval(need) ? detail : null;
    if (!isSame || this.text?.element !== toRead) this.forgetText();
    if (toRead && !this.text)
      this.text = new ReadThrough(toRead, () => {
        this.mark();
        if (this.need && this.text?.isRead) this.given.read?.(this.need);
      });
    if (isSame && key === this.key) return false;
    this.key = key;
    const { group, draw } = this.given;
    const focused = this.optionOf(document.activeElement);
    for (const { element } of this.buttons) element.remove();
    this.buttons = need.options.map((option) => {
      const element = draw(option);
      element.type = "button";
      element.addEventListener("click", () => void this.pick(option));
      return { option, element };
    });
    group.append(...this.buttons.map(({ element }) => element));
    // On another question the keyboard is on none of the answers: nobody has chosen one yet.
    const again = isSame && this.buttons.find(({ option }) => option.id === focused?.id);
    if (focused) (again ? again.element : group).focus({ preventScroll: true });
    this.mark();
    this.arrive(isSame);
    if (!isSame) this.tellOthers();
    return true;
  }

  /** The question is settled, or not shown any more. */
  clear(): void {
    if (this.need) this.tellOthers();
    all.delete(this);
    for (const { element } of this.buttons) element.remove();
    this.buttons = [];
    this.need = null;
    this.forgetText();
    this.key = "";
  }

  private forgetText(): void {
    this.text?.destroy();
    this.text = null;
  }

  /** They are only now really on the page, or in another place: the time to see them starts here. */
  appear(): void {
    this.arrive(true);
  }

  private arrive(isSame: boolean): void {
    // Which way to stop was asked for just now, and stopping never waits.
    if (this.need?.kind === "stop") this.presses.open();
    else this.presses.arrive(0, isSame);
  }

  /** Where one set was, another can be next, right under the same finger. */
  private tellOthers(): void {
    for (const other of all) if (other !== this) other.appear();
  }

  /** The keyboard goes to the group, so a second Enter of the same hand answers nothing. */
  focus(): void {
    this.given.group.focus({ preventScroll: true });
  }

  private optionOf(element: Element | null): DenOption | undefined {
    return this.buttons.find((button) => button.element === element)?.option;
  }

  private isHeld(option: DenOption | undefined): boolean {
    return !!option && this.text !== null && !this.text.isRead && !isHarmless(option);
  }

  /** Which of them can't be pressed. Not `disabled`: that would throw the keyboard out of them. */
  private mark(): void {
    const isBusy = this.need !== null && this.isUnderway(this.need);
    for (const { option, element } of this.buttons) {
      const isHeld = this.isHeld(option);
      element.setAttribute("aria-disabled", String(isBusy || isHeld));
      if (isHeld && this.text) element.setAttribute("aria-describedby", this.text.more.id);
      else element.removeAttribute("aria-describedby");
    }
    this.given.group.setAttribute("aria-busy", String(isBusy));
  }

  private async pick(option: DenOption): Promise<void> {
    const { need } = this;
    if (!need || this.isUnderway(need)) return;
    this.underway.add(need.id);
    this.mark();
    try {
      await this.given.choose(need, option);
    } finally {
      this.underway.delete(need.id);
      this.mark();
    }
  }

  /** Stopping is never busy: "stop now" counts while "finish first" is still on its way. */
  private isUnderway(need: DenNeed): boolean {
    return need.kind !== "stop" && this.underway.has(need.id);
  }
}
