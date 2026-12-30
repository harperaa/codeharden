import type { DenMessage, DenNeed, WorldHost } from "../../../model/engine";
import { troubleText } from "../../../model/trouble";
import { isInSight } from "../../../talk/in-sight";
import { scrollable } from "../../../talk/keys";
import { make, type Page } from "../page";
import type { Sky } from "../sky/sky";
import type { LetterPoint } from "../sky/swarm";
import { firstWords } from "../words";
import { Ask } from "./ask";
import type { Composer } from "./composer";
import { Exchanges } from "./exchanges";
import { lightOf, riseFrom } from "./letters";
import { roomFor } from "./room";
import { Scroll } from "./scroll";
import type { Turn } from "./turn";

/** How long the hut stays lit after the last word, and when the last exchange steps back. */
const LIT_MS = 9000;
const REST_MS = 90_000;

export interface ConversationOptions {
  host: WorldHost;
  page: Page;
  sky: Sky;
  composer: Composer;
  /** Makes "#164" in a sentence a way to its arc. */
  numberButton(number: number): HTMLButtonElement | null;
}

/**
 * The conversation. One exchange is shown at a time, at the still point; earlier ones are a scroll
 * away. When an open question comes back after something else was said is up to the engine, which
 * asks it again: only it knows whether the reply can have been read.
 */
export class Conversation {
  private readonly log: HTMLElement;
  private readonly exchanges: Exchanges;
  private shown: Turn | null = null;
  private rising = 0;
  private lit = false;
  private readonly scroll: Scroll;
  private readonly timers = new Map<string, ReturnType<typeof setTimeout>>();
  private readonly stops: (() => void)[] = [];

  constructor(private readonly options: ConversationOptions) {
    const { host, page, numberButton } = options;
    const { engine } = host;
    this.log = page.log;
    this.exchanges = new Exchanges({
      engine,
      log: page.log,
      numberButton,
      openLink: host.openLink,
      askOf: (need) => this.askOf(need),
      resized: (turn) => this.grew(turn),
      toggled: (turn) => {
        turn.settleHeight(true);
        this.hang();
      },
    });
    this.stops.push(
      engine.on("reset", () => this.rebuild()),
      engine.on("message", ({ message }) => this.hear(message)),
      engine.on("delta", ({ message }) => this.hearMore(message)),
      engine.on("said", ({ message }) => this.hearEnd(message)),
      engine.on("answered", ({ message }) => this.settleAsk(message)),
      engine.on("earlier", ({ messages }) => this.exchanges.putBefore(messages, this.shown)),
      engine.subscribe(() => this.refreshAsks()),
    );
    page.newer.addEventListener("click", () => {
      const { unseen } = this;
      if (unseen) this.show(unseen);
      options.composer.focus();
    });
    this.scroll = new Scroll(this.log, {
      isStill: () => host.reduced,
      atStart: () => this.exchanges.putBefore(this.exchanges.earlier(), this.shown),
      cameToRest: () => this.restOnExchange(),
      moved: () => this.wakeUp(),
    });
    this.rebuild();
  }

  destroy(): void {
    for (const stop of this.stops) stop();
    for (const timer of this.timers.values()) clearTimeout(timer);
    this.scroll.destroy();
    this.exchanges.destroy();
  }

  // ---- what the rest of the world asks of it -------------------------------------------------

  /** After a change of size: the exchange on screen stays where it belongs. */
  place(): void {
    for (const turn of this.exchanges.all) turn.settleHeight(true);
    const { shown, scroll } = this;
    const { browsing } = scroll;
    if (!shown) return;
    // In the middle of a long one the person stays where they are.
    if (browsing && this.isTall(shown)) this.hang();
    else this.show(shown, false);
    scroll.browsing = browsing;
  }

  /** Gives a line's letters away as points of light, if it is on screen right now. */
  release(messageId: string, limit: number): LetterPoint[] {
    const line = this.exchanges.yourLine(messageId);
    const turn = this.exchanges.of(messageId);
    if (!line || turn !== this.shown || this.scroll.browsing) return [];
    const points = lightOf(line, this.options.host.root, limit);
    line.classList.add("spent");
    return points;
  }

  /** Goes to the open question about a piece of work, or to the one which way to stop. */
  showQuestion(matches: (need: DenNeed) => boolean): boolean {
    const turn = this.exchanges.open.find(({ ask }) => ask && matches(ask.need));
    if (!turn) return false;
    this.show(turn);
    turn.ask?.focus();
    return true;
  }

  /** The question on screen, and whether what it would approve hasn't been read to its end. */
  get question(): DenNeed | null {
    const { shown, log } = this;
    return shown?.ask && isInSight(shown.body, log) ? shown.ask.need : null;
  }
  get isUnread(): boolean {
    return this.shown?.ask?.isUnread ?? false;
  }
  /** The space bar scrolls: that is by hand, unless it is an approval that does. */
  leaf(isBack: boolean): void {
    if (this.reading === this.log) this.scroll.browse(isBack);
  }
  /** What the space bar scrolls: an approval, or the conversation. */
  get reading(): HTMLElement | null {
    return scrollable(this.shown?.ask?.reading, this.log);
  }

  /** Somebody is here: the hut's window stays lit until a while after the last word. */
  keepLight(): void {
    this.lit = true;
    this.options.sky.talk(true);
    this.after("light", LIT_MS, () => {
      if (!this.options.composer.isEmpty) return this.keepLight();
      this.lit = false;
      this.options.sky.talk(false);
    });
  }

  // ---- messages ------------------------------------------------------------------------------

  private rebuild(): void {
    const { exchanges, log, scroll, shown } = this;
    // Whoever reads something from earlier goes on with it.
    const kept = scroll.browsing && shown ? exchanges.firstIn(shown) : undefined;
    const place = (shown?.element.offsetTop ?? 0) - log.scrollTop;
    exchanges.rebuild();
    this.shown = null;
    const reading = kept && exchanges.of(kept);
    const turn = reading || this.opening;
    if (!turn) {
      const note = make("section", "turn here");
      note.append(make("p", "note", firstWords(this.options.host.engine.state)));
      log.append(note);
      scroll.browsing = false;
      this.tellNewer();
      return;
    }
    this.show(turn, false);
    if (!reading) return;
    scroll.browsing = true;
    log.scrollTop = turn.element.offsetTop - place;
  }

  /** Where the page opens: at what was said last, and of several questions at the first of them. */
  private get opening(): Turn | undefined {
    const { last, open } = this.exchanges;
    return last?.isOpenQuestion && last.ask?.need.kind !== "stop" ? open[0] : last;
  }

  private hear(message: DenMessage): void {
    const isYours = message.from === "you";
    const { shown } = this;
    const turn = this.exchanges.add(message);
    if (isYours) this.keepLight();
    // It joined the exchange that is on screen, perhaps with a question that needs more room.
    if (turn === shown) {
      this.grew(turn);
      this.options.composer.look();
    } else if (isYours || message.need?.kind === "stop" || !this.isHeld(turn)) {
      const line = isYours ? this.exchanges.yourLine(message.id) : undefined;
      if (line) void this.rise(line, turn);
      this.show(turn);
    } else this.tellNewer();
    this.wakeUp();
  }

  /**
   * Whether something new waits its turn: while a question is there, while somebody reads an
   * earlier exchange, and what the Den says by itself also while a reply is on its way.
   */
  private isHeld(turn: Turn): boolean {
    const { shown, scroll } = this;
    if (scroll.browsing || shown?.isOpenQuestion) return true;
    const isWritten = shown?.speech?.done === false;
    const isAwaited =
      shown?.said && !shown.speech ? this.options.host.engine.state.speaking : isWritten;
    return turn.isAside && isAwaited;
  }

  private hearMore(message: DenMessage): void {
    this.exchanges.speech(message.id)?.update(message);
    this.wakeUp();
  }

  private hearEnd(message: DenMessage): void {
    const turn = this.exchanges.of(message.id);
    if (!turn) return;
    this.exchanges.speech(message.id)?.update(message);
    turn.element.removeAttribute("aria-busy");
    if (message.need && message.answered === null) this.exchanges.ask(turn, message.need);
    turn.ask?.show();
    this.grew(turn); // the answers need room as well
    if (turn === this.shown) this.options.composer.look();
    this.tellNewer();
    if (this.lit) this.keepLight();
  }

  private settleAsk(message: DenMessage): void {
    const turn = this.exchanges.of(message.id);
    if (!turn?.ask) return;
    const hadFocus = turn.ask.element.contains(document.activeElement);
    const { ask } = turn;
    ask.close();
    turn.ask = null;
    // Nobody has to look for a question that is settled.
    turn.isSeen = true;
    // Usually your answer becomes the next line of the conversation; if not, it is said here.
    this.after("answer", 700, () => {
      if (turn === this.shown && message.answered) ask.showAnswer(message.answered);
    });
    if (hadFocus) this.options.composer.focus();
    if (turn === this.shown) this.options.composer.look();
    this.tellNewer();
  }

  private askOf(need: DenNeed): Ask {
    const { host, composer } = this.options;
    return new Ask(need, {
      choose: async (optionId) => {
        await host.engine.choose(need.id, optionId);
        composer.focus();
      },
      failed: (reason) => composer.say(troubleText("That did not work.", reason)),
    });
  }

  /** A question that is still open can get other answers, such as putting it off. */
  private refreshAsks(): void {
    for (const { id, need, answered } of this.options.host.engine.state.messages) {
      const ask = need && answered === null ? this.exchanges.of(id)?.ask : null;
      if (ask && need && ask.need !== need) ask.update(need);
    }
  }

  // ---- which exchange is at the still point --------------------------------------------------

  private show(turn: Turn, smoothly = true): void {
    this.mark(turn);
    this.scroll.browsing = false;
    this.makeRoom();
    this.scroll.to(this.restingPlace(turn), smoothly);
    this.options.composer.look();
    this.hang();
  }

  /** This exchange is the one that is read now, wherever it stands. */
  private mark(turn: Turn): void {
    if (turn !== this.shown) turn.ask?.appear();
    this.shown = turn;
    turn.isSeen = true;
    for (const other of this.exchanges.all) {
      const here = other === turn;
      other.element.classList.toggle("here", here);
      const ways = other.element.querySelectorAll<HTMLElement>(
        ".number, a:not([aria-hidden]), .den-document button:not([aria-hidden])",
      );
      for (const way of ways) way.tabIndex = here ? 0 : -1;
    }
    this.tellNewer();
  }

  /** What came while something else was read. */
  private get unseen(): Turn | undefined {
    return this.exchanges.all.findLast((turn) => !turn.isSeen);
  }
  /** Says that there is something nobody has seen yet, with the way to it. */
  private tellNewer(): void {
    const { newer } = this.options.page;
    const { unseen, shown } = this;
    // A question comes first, and its answers stand where this would be.
    newer.hidden = !unseen || shown?.isOpenQuestion === true;
    if (!unseen || newer.hidden) return;
    const { all } = this.exchanges;
    const where = shown && all.indexOf(unseen) < all.indexOf(shown) ? "above" : "below";
    newer.textContent = `${unseen.isOpenQuestion ? "A question waits" : "More"} ${where}`;
  }

  /** An open question is read whole: while it is there, the conversation takes the room. Says so. */
  private makeRoom(): boolean {
    const { log, shown } = this;
    const room = roomFor(log, shown, this.options.sky.layout);
    if (room) for (const turn of this.exchanges.all) turn.settleHeight(true);
    return room;
  }

  /** Whether an exchange is longer than the view. */
  private isTall = ({ element }: Turn): boolean => element.offsetHeight > this.log.clientHeight + 2;

  /**
   * The top of the exchange. One longer than the view was read as it came, so it goes on at its
   * end; one that was there already is read from its beginning.
   */
  private restingPlace({ element, isOld, ask }: Turn): number {
    const beyond = element.offsetHeight - this.log.clientHeight;
    return element.offsetTop + (isOld && !ask ? 0 : Math.max(0, beyond));
  }

  /** The exchange on screen got longer or shorter while it is being said. */
  private grew(turn: Turn): void {
    const resized = turn === this.shown && this.makeRoom();
    const grown = turn.settleHeight(this.options.host.reduced);
    if (turn !== this.shown) return;
    if (grown !== 0 && this.rising > 0) {
      const up = [{ transform: "none" }, { transform: `translateY(${-grown / 2}px)` }];
      const timing = { duration: 460, easing: "cubic-bezier(.3, 0, .15, 1)" } as const;
      this.options.page.lift.animate(up, { ...timing, fill: "forwards", composite: "add" });
    }
    // With another height every exchange has another place, also the one a scroll was on its way to.
    if ((this.isTall(turn) || resized) && !this.scroll.browsing)
      this.scroll.to(this.restingPlace(turn), !resized);
    this.hang();
  }

  /** What needs you hangs right above the words that say so. */
  private hang(): void {
    const { sky, host } = this.options;
    const { layout } = sky;
    const log = this.log.getBoundingClientRect();
    const top = log.top - host.root.getBoundingClientRect().top;
    const middle = log.left - host.root.getBoundingClientRect().left + log.width / 2;
    const wide = layout.shape === "wide";
    const asks = this.shown?.isOpenQuestion ?? false;
    const half = (this.shown?.body.offsetHeight ?? 0) / 2;
    const above = asks ? top + log.height / 2 - half - (wide ? 34 : 26) : top + 6;
    sky.hangAt(
      middle,
      Math.max(above, top + (wide ? 2 : -9)),
      this.shown?.ask?.need.workId ?? null,
    );
  }

  /** Scrolling by hand comes to rest on a whole exchange, unless that one is longer than the view. */
  private restOnExchange(): void {
    const { all, last } = this.exchanges;
    const { scrollTop: top, clientHeight } = this.log;
    /** How much of it is in view. */
    const share = ({ element: { offsetTop, offsetHeight } }: Turn) =>
      Math.min(offsetTop + offsetHeight, top + clientHeight) - Math.max(offsetTop, top);
    const most = all.reduce<Turn | null>(
      (best, turn) => (best === null || share(turn) > share(best) ? turn : best),
      null,
    );
    if (!most) return;
    if (this.isTall(most)) {
      this.mark(most);
      this.options.composer.look();
      this.hang();
      // Who is back at the end of what was said last goes on with whatever comes.
      this.scroll.browsing = most !== last || !this.scroll.isAtEnd;
      return;
    }
    this.show(most);
    this.scroll.browsing = most !== last;
  }

  // ---- small things --------------------------------------------------------------------------

  private async rise(line: HTMLElement, turn: Turn): Promise<void> {
    const { page, host } = this.options;
    if (host.reduced) return;
    const { lift, field, form } = page;
    if (this.rising === 0) for (const animation of lift.getAnimations()) animation.cancel();
    this.rising++;
    line.classList.add("away");
    form.classList.add("sent");
    const shift = this.log.scrollTop - this.restingPlace(turn);
    await riseFrom({ line, shift, field, layer: lift, root: host.root });
    line.classList.remove("away");
    this.rising--;
    if (this.rising === 0) form.classList.remove("sent");
  }

  /** After a while without news even the last exchange steps back a little. */
  private wakeUp(): void {
    this.log.classList.remove("resting");
    this.after("rest", REST_MS, () => {
      if (!this.shown?.isOpenQuestion) this.log.classList.add("resting");
    });
  }

  private after(name: string, ms: number, then: () => void): void {
    clearTimeout(this.timers.get(name));
    this.timers.set(name, setTimeout(then, ms));
  }
}
