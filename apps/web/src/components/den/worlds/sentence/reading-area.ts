import type { DenNeed, DenOption } from "../../model/engine";
import { AnswerSet } from "../../talk/answer-set";
import { scrollable } from "../../talk/keys";
import type { Frame } from "./marks";
import type { Page } from "./pages";
import type { Parts } from "./parts";

/** The most of the page that what is read may take, and the same for what is being approved. */
const SHARE = 0.58;
const APPROVAL_SHARE = 0.84;

/**
 * What is read at a reading size, below the text at full scale: choices too long to be words in the
 * question, what helps to decide it, or the rest of a long reply. It scrolls inside its own room,
 * so nothing in it is ever cut off.
 */
export class ReadingArea {
  private readonly answers: AnswerSet;
  /** Approvals whose whole text has been on screen. */
  private readonly read = new Set<string>();

  constructor(
    private readonly parts: Parts,
    choose: (need: DenNeed, option: DenOption) => Promise<void>,
  ) {
    this.answers = new AnswerSet({
      group: parts.choices,
      draw: drawChoice,
      choose,
      read: (need) => this.read.add(textKey(need)),
    });
  }

  hasRead(need: DenNeed): boolean {
    return this.read.has(textKey(need));
  }

  /** What the space bar scrolls here: an approval, or a long reply. */
  get scrolling(): HTMLElement | null {
    return scrollable(this.answers.text?.element, this.parts.reading);
  }

  /** Puts in what the page has, and says how much of `room` it needs, in px. */
  fill(page: Page, room: number): number {
    const { reading, detail, choices } = this.parts;
    if (detail.textContent !== (page.detail ?? "")) detail.textContent = page.detail ?? "";
    detail.dataset.code = String(page.isCode ?? false);
    detail.id = "sentence-detail";
    const { need } = page;
    if (need && page.isList) {
      const { answers } = this;
      answers.show(need, page.detail ? detail : null);
      // Nobody reaches the buttons of an approval without passing what they allow.
      if (answers.text) choices.before(detail, answers.text.more);
      else choices.after(detail);
    } else this.answers.clear();
    const isLong = !!page.body || page.kind === "field";
    const isShown = isLong || !!page.detail || (need !== undefined && page.isList === true);
    reading.classList.toggle("is-shown", isShown);
    if (!isShown) return 0;
    if (isLong) return page.main.length ? room * 0.52 : room;
    reading.style.height = "auto";
    const { text } = this.answers;
    const missing = text ? text.wanted - text.element.offsetHeight : 0;
    return Math.min(reading.offsetHeight + missing + 34, room * (text ? APPROVAL_SHARE : SHARE));
  }

  /** `top`: where the text above it ends. */
  place(page: Page, frame: Frame, top: number): void {
    const { reading } = this.parts;
    if (!reading.classList.contains("is-shown")) return;
    const y = Math.round(top + (page.main.length ? (frame.isPhone ? 30 : 36) : 0));
    const room = Math.max(80, frame.height - frame.footRoom + 24 - y);
    Object.assign(reading.style, {
      left: `${frame.margin}px`,
      top: `${y}px`,
      width: `${frame.width - frame.margin * 2}px`,
    });
    const { text } = this.answers;
    // What is being approved scrolls by itself, and its buttons stay where they are.
    if (text) text.fit(room - (reading.scrollHeight - text.element.offsetHeight));
    const isTall = !!page.body || reading.scrollHeight > room;
    reading.style.height = isTall ? `${room}px` : "auto";
    reading.classList.toggle("is-tall", isTall);
    // What scrolls has to be reachable by keyboard too.
    reading.tabIndex = isTall ? 0 : -1;
  }
}

/** The same question can come to ask for something else, which nobody has read then. */
const textKey = ({ id, detail }: DenNeed) => JSON.stringify([id, detail]);

/** One choice of a list, here and in the conversation. */
export function drawChoice({ label, hint, primary }: DenOption): HTMLButtonElement {
  const button = document.createElement("button");
  button.dataset.primary = String(primary ?? false);
  const name = document.createElement("span");
  name.className = "sentence-choice-label";
  name.textContent = label;
  button.append(name);
  if (hint) {
    const small = document.createElement("small");
    small.textContent = hint;
    button.append(small);
  }
  return button;
}
