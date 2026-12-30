import { DOCUMENT } from "../../../model/documents";
import type { DenEngine, DenMessage, DenNeed, DenOption } from "../../../model/engine";
import { troubleText } from "../../../model/trouble";
import { DocumentBlocks } from "../../../talk/document-block";
import { isInSight } from "../../../talk/in-sight";
import { scrollable } from "../../../talk/keys";
import { type Notice, showNotice } from "../../../talk/notice";
import { Asking } from "./asking";
import type { Cleanup } from "./dom";
import { make } from "./dom";
import { prose } from "./prose";

/** Older words leave this long after newer ones came. */
const LEAVE_MS = 2200;
/** Words that were called back leave this long after the last look at them. */
const CLOSE_MS = 3500;
/** After this long without a word, how things stand is more use than the last exchange. */
const REST_MS = 10 * 60_000;
/** The same, for a conversation that was already over when the world opened. */
const STALE_MS = 30 * 60_000;
/** A scroll belongs to the hand that began it for this long after its last movement. */
const BY_HAND_MS = 400;
/** This near the first message, the ones before it are loaded. */
const NEAR_TOP = 200;
const LONG_TEXT = 280;

interface Row {
  message: DenMessage;
  element: HTMLElement;
  words: HTMLElement;
  /** Its question, while that is open. */
  asking: Asking | null;
  documents: DocumentBlocks;
}

/**
 * The conversation: only the last exchange is lit. What came before leaves, and comes back while
 * somebody scrolls or tabs to it. After a while without a word, one line says how things stand.
 */
export class Conversation {
  readonly log = make("div", "log");
  private readonly standing = make("p", "standing");
  private readonly trouble = make("p", "trouble");
  private readonly rows = new Map<string, Row>();
  /** Somebody scrolled to something else: the page stays there. */
  private held = false;
  /** When a hand last moved it; only then is a scroll the person's own. */
  private handledAt = Number.NEGATIVE_INFINITY;
  private recalled = false;
  /** The last exchange has been left alone for so long that the standing line took over. */
  private resting = false;
  private leaving: ReturnType<typeof setTimeout> | undefined;
  private closing: ReturnType<typeof setTimeout> | undefined;
  private rest: ReturnType<typeof setTimeout> | undefined;

  constructor(
    private readonly engine: DenEngine,
    private readonly on: {
      /** The words that show changed: the dark behind them has to follow. */
      shaped: () => void;
      /** Something was chosen: the keyboard goes back to the message field. */
      settled: () => void;
      /** Says why something didn't work, where they write; null once that has been read. */
      tell: (text: string | null) => void;
      describe: () => string;
      openLink: (href: string) => void;
    },
    private readonly reduced: () => boolean,
    cleanup: Cleanup,
  ) {
    const { log } = this;
    log.setAttribute("role", "log");
    log.setAttribute("aria-live", "polite");
    log.setAttribute("aria-label", "Conversation");
    log.tabIndex = 0;
    this.standing.setAttribute("role", "status");
    this.trouble.setAttribute("role", "alert");
    this.trouble.hidden = true;
    cleanup.listen(
      log,
      "scroll",
      () => {
        const now = performance.now();
        if (now - this.handledAt < BY_HAND_MS) {
          this.handledAt = now;
          this.held = Math.abs(log.scrollTop - this.restsAt()) > 40;
        }
        if (this.recalled) this.recall();
        this.loadEarlier();
      },
      { passive: true },
    );
    const handled = () => {
      this.handledAt = performance.now();
    };
    const reached = () => this.leaf();
    // By the time a wheel is heard the words have moved from under the pointer, and faded ones
    // take no pointer at all: what counts is that it turned in this column.
    const turned = ({ clientX: x, clientY: y, target }: WheelEvent) => {
      const { left, right, top, bottom } = log.getBoundingClientRect();
      const here = target instanceof Node && log.closest("[data-world]")?.contains(target);
      if (here && x > left && x < right && y > top && y < bottom) reached();
    };
    // Whatever takes some of its height (a longer draft, no connection), its end stays in view.
    const heights = new ResizeObserver(() => this.toEnd());
    heights.observe(log);
    cleanup.add(() => heights.disconnect());
    cleanup.listen(window, "wheel", turned, { passive: true });
    cleanup.listen(log, "touchmove", reached, { passive: true });
    cleanup.listen(log, "keydown", handled);
    cleanup.listen(log, "focusin", () => {
      if (this.isReadByKeyboard()) this.recall();
    });
    cleanup.listen(log, "focusout", () => {
      if (this.recalled) this.recall();
    });
    cleanup.add(() => {
      for (const { documents } of this.rows.values()) documents.destroy();
      clearTimeout(this.leaving);
      clearTimeout(this.closing);
      clearTimeout(this.rest);
    });
  }

  /** The elements in their order on the page. */
  get elements(): HTMLElement[] {
    return [this.log, this.standing, this.trouble];
  }

  get last(): Row | undefined {
    return [...this.rows.values()].at(-1);
  }

  /** Whether what would be approved hasn't been read to its end. */
  get isUnread(): boolean {
    return this.foot?.asking?.isUnread ?? false;
  }

  /** The message that asks something now, if one does. */
  get asking(): DenMessage | null {
    for (const { message } of [...this.rows.values()].reverse())
      if (message.need && message.answered === null) return message;
    return null;
  }

  /** The question that can be read right now: it isn't one that has been scrolled away from. */
  get question(): DenNeed | null {
    const row = this.asking && this.rows.get(this.asking.id);
    return row && isInSight(row.element, this.log) ? row.message.need : null;
  }

  /** It scrolls by hand now, whatever the hand is on. */
  leaf(): void {
    this.handledAt = performance.now();
    this.recall();
  }

  /** What the space bar scrolls: an approval, or the conversation. */
  get reading(): HTMLElement | null {
    return scrollable(this.foot?.asking?.reading, this.log);
  }

  reset(messages: readonly DenMessage[]): void {
    for (const { asking, documents } of this.rows.values()) {
      asking?.remove();
      documents.destroy();
    }
    this.log.replaceChildren();
    this.rows.clear();
    this.held = false;
    this.recalled = false;
    delete this.log.dataset.recalled;
    for (const message of messages) this.append(message);
    const last = messages.at(-1);
    const over = !last || (!last.streaming && this.engine.now() - last.at > STALE_MS);
    this.setResting(over && !this.asking);
    this.recede(true);
    this.toEnd();
  }

  add(message: DenMessage): void {
    this.setResting(false);
    const row = this.append(message);
    row.element.dataset.new = "";
    this.recede();
    this.toEnd(true);
  }

  private append(message: DenMessage): Row {
    const element = make("div", `row ${message.from}`);
    const { partner } = this.engine.state;
    const name =
      message.from === "you" ? "You" : partner.charAt(0).toUpperCase() + partner.slice(1);
    const who = make("span", "sr-only", `${name}: `);
    const words = make("div", "words");
    element.append(who, words);
    const documents = new DocumentBlocks({
      resized: () => this.toEnd(),
      // It opens where it is; the page stays there until something new is said.
      toggled: () => {
        this.held = Math.abs(this.log.scrollTop - this.restsAt()) > 40;
        this.on.shaped();
      },
    });
    const row: Row = { message, element, words, asking: null, documents };
    this.rows.set(message.id, row);
    this.write(row);
    this.log.append(element);
    if (message.need && message.answered === null) this.ask(row);
    return row;
  }

  /** What came before the first message here; whoever is reading stays where they are. */
  addEarlier(messages: readonly DenMessage[]): void {
    const { log } = this;
    const fromEnd = log.scrollHeight - log.scrollTop;
    const later = [...this.rows];
    this.rows.clear();
    const first = later[0]?.[1].element ?? null;
    for (const message of messages) {
      const { element } = this.append(message);
      element.classList.add("old", "gone");
      log.insertBefore(element, first);
    }
    for (const [id, row] of later) this.rows.set(id, row);
    log.scrollTop = log.scrollHeight - fromEnd;
  }

  private loadEarlier(): void {
    if (this.recalled && this.engine.state.earlier && this.log.scrollTop < NEAR_TOP)
      this.engine.loadEarlier();
  }

  /** Writes what has arrived. While more follows it stays plain, and is set properly at the end. */
  private write({ message, words, element, documents }: Row): void {
    const { text, streaming } = message;
    documents.show(message.documents);
    element.classList.toggle("long", text.length > LONG_TEXT);
    if (streaming) {
      this.log.setAttribute("aria-busy", "true");
      const parts = text.split(/\n{2,}/).map((part) => ({ part, isDocument: part === DOCUMENT }));
      let next = 0;
      words.replaceChildren(
        ...parts.map(({ part, isDocument }) =>
          isDocument ? documents.at(next++) : make("p", "", part),
        ),
      );
    } else if (message.from === "you") words.replaceChildren(make("p", "", text));
    else words.replaceChildren(...prose(message, this.on.openLink, (i) => documents.at(i)));
  }

  /** More words of a message, fading in where the last ones stopped. */
  extend(message: DenMessage, delta: string): void {
    const row = this.rows.get(message.id);
    if (!row) return;
    row.documents.show(message.documents);
    const [first = "", ...rest] = delta.split(/\n{2,}/);
    let paragraph = row.words.lastElementChild;
    if (first && !paragraph?.matches("p")) {
      paragraph = make("p");
      row.words.append(paragraph);
    }
    const append = (to: Element, text: string) =>
      to.append(this.reduced() ? text : make("span", "said", text));
    if (first && paragraph) append(paragraph, first);
    for (const text of rest) {
      if (text === DOCUMENT) {
        const before = row.words.querySelectorAll(":scope > .den-document-place").length;
        row.words.append(row.documents.at(before));
        continue;
      }
      const next = make("p");
      append(next, text);
      row.words.append(next);
    }
    row.element.classList.toggle("long", message.text.length > LONG_TEXT);
    this.toEnd();
  }

  finish(message: DenMessage): void {
    this.log.removeAttribute("aria-busy");
    const row = this.rows.get(message.id);
    // The last words are still fading in; setting them again now would cut that short.
    if (row)
      setTimeout(() => {
        if (this.rows.get(message.id) === row) this.write(row);
        this.toEnd();
      }, 450);
    this.recede();
  }

  /** What it asks is answered right here, with real buttons. */
  private ask(row: Row): void {
    const { need, text } = row.message;
    if (!need) return;
    if (row.asking) {
      // The same question can get other answers, such as putting it off.
      row.asking.show(need, text);
      return;
    }
    row.asking = new Asking((asked, option) => this.choose(asked.id, option));
    row.asking.show(need, text);
    row.element.classList.add("asks");
    row.element.append(...row.asking.elements);
  }

  private async choose(needId: string, option: DenOption): Promise<void> {
    this.held = false;
    this.on.tell(null);
    try {
      await this.engine.choose(needId, option.id);
      if (!option.opens) this.on.settled();
    } catch (error) {
      this.on.tell(troubleText("That didn't go through.", error));
    }
  }

  /** Follows what the engine knows: needs that came with a message later, or were settled. */
  sync(): void {
    for (const row of this.rows.values()) {
      const { message } = row;
      const open = message.need !== null && message.answered === null;
      if (open) this.ask(row);
      if (open || !row.asking) continue;
      row.asking.remove();
      row.asking = null;
      row.element.classList.remove("asks");
      this.recede();
    }
    if (this.resting) this.describe();
  }

  /** Says that something didn't work, until the next thing does. */
  complain(notice: Notice | null): void {
    this.trouble.hidden = !notice;
    showNotice(this.trouble, notice);
    this.on.shaped();
  }

  private describe(): void {
    const text = this.on.describe();
    if (this.standing.textContent !== text) this.standing.textContent = text;
  }

  private setResting(resting: boolean): void {
    clearTimeout(this.rest);
    if (!resting) this.rest = setTimeout(() => !this.asking && this.setResting(true), REST_MS);
    if (resting === this.resting && this.standing.textContent) return;
    this.resting = resting;
    if (resting) this.describe();
    this.standing.hidden = !resting;
    this.log.dataset.resting = String(resting);
    this.on.shaped();
  }

  // ---- what is lit ---------------------------------------------------------------------------

  /** Keeps the last exchange, and lets everything before it go. */
  private recede(atOnce = false): void {
    const rows = [...this.rows.values()];
    const answersYou = rows.at(-2)?.message.from === "you";
    const first = rows.length - (answersYou ? 2 : 1);
    rows.forEach((row, i) => {
      const old = i < first && !row.asking;
      const { classList } = row.element;
      if (old && (atOnce || classList.contains("old"))) classList.add("gone");
      if (!old) classList.remove("gone");
      classList.toggle("old", old);
    });
    clearTimeout(this.leaving);
    this.leaving = setTimeout(() => {
      for (const { element } of rows) if (element.matches(".old")) element.classList.add("gone");
      this.on.shaped();
    }, LEAVE_MS);
    this.on.shaped();
  }

  /** Brings the earlier words back for as long as somebody looks at them. */
  recall(): void {
    clearTimeout(this.closing);
    if (!this.recalled) {
      this.recalled = true;
      this.loadEarlier();
      this.log.dataset.recalled = "";
      this.on.shaped();
    }
    this.closing = setTimeout(() => {
      if (this.held || this.isReadByKeyboard()) return this.recall();
      this.recalled = false;
      delete this.log.dataset.recalled;
      this.on.shaped();
    }, CLOSE_MS);
  }

  /** The keyboard is on the conversation, or on a link in words that have left. */
  private isReadByKeyboard(): boolean {
    const { activeElement } = document;
    if (!activeElement?.matches(":focus-visible")) return false;
    return activeElement === this.log || this.log.contains(activeElement.closest(".row.old"));
  }

  /** The message at the foot of the page: an open question stays there, whatever is said after it. */
  private get foot(): Row | undefined {
    const rows = [...this.rows.values()];
    return rows.findLast((row) => row.asking) ?? rows.at(-1);
  }

  /**
   * Where the page rests: at the end; or, when the message there is taller than there is room for,
   * where that begins. Its first line is never under the fade at the top.
   */
  private restsAt(): number {
    const { log, foot } = this;
    const end = Math.max(0, log.scrollHeight - log.clientHeight);
    if (!foot) return end;
    return Math.min(end, Math.max(0, foot.element.offsetTop - log.offsetTop - this.fade));
  }
  private get fade(): number {
    return Number.parseFloat(getComputedStyle(this.log).paddingTop);
  }

  toEnd(smoothly = false): void {
    const { log, foot, fade } = this;
    foot?.asking?.fit(foot.element, log.clientHeight - fade);
    if (this.held) return;
    const behavior = smoothly && !this.reduced() ? "smooth" : "instant";
    this.log.scrollTo({ top: this.restsAt(), behavior });
    this.on.shaped();
  }

  /** The person spoke: whatever they were reading, the answer comes at the end. */
  follow(): void {
    this.held = false;
  }

  /** The top of the words that show, in the page's own pixels. */
  readingTop(): number {
    const top = this.log.getBoundingClientRect().top;
    if (this.resting && !this.recalled) return this.standing.getBoundingClientRect().top;
    for (const { element } of this.rows.values())
      if (this.recalled || !element.classList.contains("gone"))
        return Math.max(top, element.getBoundingClientRect().top);
    return this.log.getBoundingClientRect().bottom;
  }

  wordsOf(messageId: string): Row | undefined {
    return this.rows.get(messageId);
  }

  wordsEnd(): DOMRect {
    return (this.last?.words ?? this.standing).getBoundingClientRect();
  }
}
