import type { DenEngine, DenMessage, DenNeed } from "../../model/engine";
import { make } from "./dom";
import { Prose } from "./prose";
import type { Space } from "./space";
import { greeting } from "./wording";

/** The share of the view the last exchange may take before it scrolls. */
const MOST = { wide: 0.38, narrow: 0.42 };
/** A word that begins a new line waits until the lines above have made room for it. */
const MAKE_ROOM_MS = 170;
/** What is said to you within this time of the last words belongs to them. */
const SAME_BREATH_MS = 45_000;
/** How long the last exchange stays at full strength without anything new. */
const DIM_AFTER_MS = 60_000;

interface Shown {
  element: HTMLElement;
  prose: Prose | null;
}

/**
 * What was just said. Only the last exchange is on screen; earlier ones are a scroll away. What
 * stays on screen when something is added moves over smoothly.
 */
export class Conversation {
  readonly log = make("div", "log", {
    role: "log",
    "aria-live": "polite",
    "aria-label": "Conversation",
    tabindex: "0",
  });
  private readonly list = make("div", "messages");
  private readonly shown = new Map<string, Shown>();
  /** Where each message on screen was laid out last, to move it from there. */
  private places = new Map<string, number>();
  private inView = new Set<string>();
  private scrolledBack = false;
  /** The last thing that began to move up. */
  private rising: Animation | null = null;
  private makingRoom = false;
  /** Words that have arrived but wait for their line to be free. */
  private coming: HTMLElement[] = [];
  private showing = 0;
  private dimming = 0;
  private returning = 0;

  constructor(
    private readonly engine: DenEngine,
    private readonly space: Space,
    private readonly openLink: (href: string) => void,
    /** The words take another shape now. */
    private readonly onChange: () => void,
    /** Somebody scrolled back, or is at the end again. */
    private readonly onLookBack: () => void,
    /** All the height there is for these words. */
    private readonly wholeRoom: () => number,
  ) {
    this.log.append(this.list);
    this.log.addEventListener("wheel", this.onWheel, { passive: true });
    this.log.addEventListener("touchmove", this.onTouch, { passive: true });
    this.log.addEventListener("keydown", this.onKey);
    this.log.addEventListener("scroll", this.onScroll, { passive: true });
  }
  destroy(): void {
    clearTimeout(this.dimming);
    clearTimeout(this.returning);
    clearTimeout(this.showing);
    for (const { prose } of this.shown.values()) prose?.destroy();
  }

  elementOf(messageId: string): HTMLElement | null {
    return this.shown.get(messageId)?.element ?? null;
  }
  heightOf(messageId: string): number {
    return this.elementOf(messageId)?.offsetHeight ?? 0;
  }
  /** A question too long for its place is set smaller. */
  setSmaller(messageId: string, isSmaller: boolean): void {
    this.elementOf(messageId)?.classList.toggle("smaller", isSmaller);
  }
  /** Whether a message can be seen without scrolling. */
  isInView(messageId: string): boolean {
    return this.lastExchange().some((m) => m.id === messageId);
  }

  /** The same, also while somebody has scrolled back to something else. */
  isShowing(messageId: string): boolean {
    return !this.scrolledBack && this.isInView(messageId);
  }

  /** Replaces everything: the state was reset. */
  fill(): void {
    this.list.replaceChildren();
    for (const { prose } of this.shown.values()) prose?.destroy();
    this.shown.clear();
    this.places.clear();
    this.inView.clear();
    this.coming = [];
    this.makingRoom = false;
    clearTimeout(this.showing);
    this.scrolledBack = false;
    const { messages } = this.engine.state;
    for (const message of messages) this.create(message);
    if (!messages.length) this.greet();
    this.wake();
    this.arrange(false);
  }
  private greet(): void {
    const element = make("div", "message den greeting");
    element.textContent = greeting(this.engine.state);
    this.list.append(element);
  }

  add(message: DenMessage): void {
    this.list.querySelector(".greeting")?.remove();
    if (this.shown.has(message.id)) {
      this.grow(message);
      return;
    }
    this.scrolledBack = false;
    this.create(message);
    this.wake();
    this.arrange();
  }
  private create(message: DenMessage): void {
    const element = make("div", `message ${message.from}`);
    // A person's own words are shown as they typed them; they may become a string.
    const prose =
      message.from === "den" ? new Prose(element, this.openLink, this.onDocument) : null;
    if (prose) prose.update(message);
    else element.textContent = message.text;
    this.shown.set(message.id, { element, prose });
    this.list.append(element);
  }

  private readonly onDocument = {
    resized: () => this.arrange(false),
    /** Opened, it is read from its beginning, like something that was scrolled back to. */
    toggled: (block: HTMLElement) => {
      this.scrolledBack = this.list.offsetHeight > this.room() + 4;
      this.wake();
      this.arrange(false);
      if (this.scrolledBack)
        this.log.scrollTop +=
          block.getBoundingClientRect().top - this.log.getBoundingClientRect().top - 24;
      this.onLookBack();
    },
  };

  /** Older messages, before the ones that are here. What is being read keeps its place. */
  putBefore(messages: DenMessage[]): void {
    const next = this.list.firstElementChild;
    if (!(next instanceof HTMLElement) || messages.length === 0) return;
    const place = next.offsetTop - this.log.scrollTop;
    for (const message of messages) {
      this.create(message);
      const element = this.shown.get(message.id)?.element;
      if (element) next.before(element);
    }
    this.scrolledBack = true;
    this.arrange(false);
    this.log.scrollTop = next.offsetTop - place;
  }

  /** More of a message has arrived. */
  grow(message: DenMessage): void {
    const shown = this.shown.get(message.id);
    if (!shown?.prose) return;
    const before = shown.element.offsetHeight;
    const words = shown.prose.update(message);
    const grew = shown.element.offsetHeight > before + 1;
    for (const word of words) word.classList.add("coming");
    this.coming.push(...words);
    this.wake();
    this.arrange();
    if (grew && this.rising) this.makeRoom(this.rising);
    else if (!this.makingRoom) this.showWords();
  }

  /** Shows the words that wait once the lines above them have moved up. */
  private makeRoom(rising: Animation): void {
    this.makingRoom = true;
    const show = () => {
      clearTimeout(this.showing);
      if (this.log.isConnected) this.showing = window.setTimeout(this.showWords, MAKE_ROOM_MS);
    };
    rising.ready.then(show, show);
  }
  private showWords = (): void => {
    clearTimeout(this.showing);
    this.makingRoom = false;
    for (const word of this.coming) word.classList.replace("coming", "new");
    this.coming = [];
  };

  /** The question that waits in the conversation: the latest one, and there is one at a time. */
  openQuestion(): { need: DenNeed; message: DenMessage } | null {
    const message = this.engine.state.messages.findLast((m) => m.need && m.answered === null);
    return message?.need ? { need: message.need, message } : null;
  }

  /**
   * The last words said to you, with what the person said right before them. What was said just
   * before in the same breath stays too, while there is room.
   */
  private lastExchange(): DenMessage[] {
    const { messages } = this.engine.state;
    const last = messages.at(-1);
    if (!last) return [];
    const heightOf = (m: DenMessage) => this.heightOf(m.id);
    let used = heightOf(last);
    let from = messages.length - 1;
    while (from > 0) {
      const before = messages[from - 1] as DenMessage;
      const belongs = before.from !== last.from || last.at - before.at < SAME_BREATH_MS;
      used += heightOf(before);
      if (!belongs || used > this.room()) break;
      from--;
      if (before.from !== last.from) break;
    }
    return messages.slice(from);
  }
  private room(): number {
    return Math.max(120, this.space.height * (this.space.narrow ? MOST.narrow : MOST.wide));
  }

  /** Lays the last exchange out and moves what was already there to its new place. */
  arrange(animate = true): void {
    const exchange = this.lastExchange();
    const heightOf = (m: DenMessage) => this.heightOf(m.id);
    const height = this.scrolledBack
      ? this.room()
      : exchange.reduce((sum, m) => sum + heightOf(m), 0) ||
        (this.list.querySelector<HTMLElement>(".greeting")?.offsetHeight ?? 0);
    const before = this.log.offsetHeight;
    const asks = !this.scrolledBack && this.openQuestion() !== null;
    const most = asks ? Math.max(120, this.wholeRoom()) : this.room() * 1.35;
    this.log.style.height = `${Math.min(height, most)}px`;
    // Not `scrollHeight`: that grows with words that are still on their way.
    if (!this.scrolledBack) this.log.scrollTop = this.list.offsetHeight - this.log.clientHeight;

    let changed = this.log.offsetHeight !== before;
    const places = new Map<string, number>();
    const { messages } = this.engine.state;
    for (const message of messages.slice(-5)) {
      const element = this.shown.get(message.id)?.element;
      if (!element) continue;
      const place = this.placeOf(element);
      const was = this.places.get(message.id);
      places.set(message.id, place);
      if (was !== undefined && Math.abs(was - place) < 1) continue;
      changed = true;
      const inView = exchange.includes(message);
      const wasInView = this.inView.has(message.id);
      if (!animate || this.space.still || this.scrolledBack || !(inView || wasInView)) continue;
      // Your words rise from the line you wrote them on.
      if (was !== undefined) this.rise(element, was - place, inView);
      else if (message.from === "you") this.rise(element, this.lineHeight() * 1.55);
    }
    this.places = places;
    this.inView = new Set(exchange.map((message) => message.id));
    if (changed) this.onChange();
  }
  /** The top of a message on screen, wherever an animation has it right now. */
  private placeOf(element: HTMLElement): number {
    const parent = element.offsetParent?.getBoundingClientRect().top ?? 0;
    return parent + element.offsetTop - this.log.scrollTop;
  }
  private lineHeight(): number {
    return Number.parseFloat(getComputedStyle(this.log).lineHeight) || 37;
  }
  /** Moves an element to its place from `from` pixels away; what is over fades on its way. */
  private rise(element: HTMLElement, from: number, stays = true): void {
    const rising = element.animate(
      [{ transform: `translateY(${from}px)` }, { transform: "none" }],
      // Added up: the next line may come while this one still moves.
      { duration: 560, easing: "cubic-bezier(.16, 1, .3, 1)", composite: "add" },
    );
    if (stays) this.rising = rising;
    else element.animate([{ opacity: 1 }, { opacity: 0 }, { opacity: 0 }], { duration: 560 });
  }

  /** Every line of text on screen, as the browser broke them. */
  lines(): DOMRect[] {
    const rects: DOMRect[] = [];
    const range = document.createRange();
    const top = this.log.getBoundingClientRect().top;
    const greeting = this.list.querySelector<HTMLElement>(".greeting");
    const elements = this.lastExchange().map((m) => this.shown.get(m.id)?.element);
    for (const element of greeting ? [greeting] : elements) {
      if (!element) continue;
      range.selectNodeContents(element);
      // Where it will be once it has stopped moving.
      const moving = this.placeOf(element) - element.getBoundingClientRect().top;
      // A document is one shape, whatever is in it and however much of that shows.
      const isSplit = element.querySelector(":scope > .document") !== null;
      const shapes = isSplit
        ? [...element.children].flatMap((part) => {
            if (part.matches(".document")) return [part.getBoundingClientRect()];
            range.selectNodeContents(part);
            return [...range.getClientRects()];
          })
        : range.getClientRects();
      for (const rect of shapes) {
        const placed = new DOMRect(rect.x, rect.y + moving, rect.width, rect.height);
        if (placed.width > 1 && placed.bottom > top) rects.push(placed);
      }
    }
    return rects;
  }

  /** Something is new, or a hand is near: full strength again, for a while. */
  wake(): void {
    clearTimeout(this.dimming);
    this.log.classList.remove("dim");
    this.dimming = window.setTimeout(() => {
      if (!this.openQuestion()) this.log.classList.add("dim");
    }, DIM_AFTER_MS);
  }

  // ---- looking back ------------------------------------------------------------------------

  lookBack(): void {
    if (this.log.scrollTop < this.room() && this.engine.state.earlier) this.engine.loadEarlier();
    if (this.scrolledBack || this.list.offsetHeight <= this.log.clientHeight + 4) return;
    this.scrolledBack = true;
    this.wake();
    this.arrange(false);
    this.onLookBack();
  }
  private onWheel = (event: WheelEvent) => {
    if (event.deltaY < 0) this.lookBack();
  };
  private onTouch = () => this.lookBack();
  private onKey = (event: KeyboardEvent) => {
    if (["ArrowUp", "PageUp", "Home"].includes(event.key)) this.lookBack();
  };
  private atEnd = () => this.log.scrollTop + this.log.clientHeight >= this.list.offsetHeight - 1;
  /** Back at the end for a moment: only the last exchange again. */
  private onScroll = () => {
    clearTimeout(this.returning);
    if (this.scrolledBack && this.log.scrollTop < this.room()) this.lookBack();
    if (!this.scrolledBack || !this.atEnd()) return;
    this.returning = window.setTimeout(() => {
      if (!this.atEnd()) return;
      this.scrolledBack = false;
      this.arrange(false);
      this.onLookBack();
    }, 900);
  };
}
