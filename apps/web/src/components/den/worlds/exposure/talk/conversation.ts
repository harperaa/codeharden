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
import { lightOf, riseFrom } from "./letters";
import { roomFor } from "./room";
import { Scroll } from "./scroll";
import { Speech } from "./speech";
import { Turn } from "./turn";

/** The exchanges kept on the page; older ones come back when somebody scrolls that far. */
const MOST_TURNS = 60;
/** How long something newer is read before an open question comes back. */
const READ_MS = 6500;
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
 * away. A question that is still open always comes back once something newer has been read.
 */
export class Conversation {
  private readonly log: HTMLElement;
  private turns: Turn[] = [];
  private readonly turnOf = new Map<string, Turn>();
  private readonly yourLines = new Map<string, HTMLElement>();
  private shown: Turn | null = null;
  /** Older exchanges are put before the others: none is forgotten meanwhile. */
  private lookingBack = false;
  private rising = 0;
  private lit = false;
  private readonly scroll: Scroll;
  private readonly timers = new Map<string, ReturnType<typeof setTimeout>>();
  private readonly stops: (() => void)[] = [];

  constructor(private readonly options: ConversationOptions) {
    const { engine } = options.host;
    this.log = options.page.log;
    this.stops.push(
      engine.on("reset", () => this.rebuild()),
      engine.on("message", ({ message }) => this.hear(message)),
      engine.on("delta", ({ message }) => this.hearMore(message)),
      engine.on("said", ({ message }) => this.hearEnd(message)),
      engine.on("answered", ({ message }) => this.settleAsk(message)),
      engine.on("earlier", ({ messages }) => this.putBefore(messages)),
      engine.subscribe(() => {
        this.refreshAsks();
        this.showThinking();
      }),
    );
    this.scroll = new Scroll(this.log, {
      isStill: () => options.host.reduced,
      atStart: () => this.showEarlier(),
      cameToRest: () => this.restOnExchange(),
      moved: () => this.wakeUp(),
    });
    this.rebuild();
  }

  destroy(): void {
    for (const stop of this.stops) stop();
    for (const timer of this.timers.values()) clearTimeout(timer);
    this.scroll.destroy();
    for (const turn of this.turns) turn.destroy();
  }

  // ---- what the rest of the world asks of it -------------------------------------------------

  /** After a change of size: the exchange on screen stays where it belongs. */
  place(): void {
    for (const turn of this.turns) turn.settleHeight(true);
    if (this.shown) this.show(this.shown, false);
  }

  /** Gives a line's letters away as points of light, if it is on screen right now. */
  release(messageId: string, limit: number): LetterPoint[] {
    const line = this.yourLines.get(messageId);
    const turn = this.turnOf.get(messageId);
    if (!line || turn !== this.shown || this.scroll.browsing) return [];
    const points = lightOf(line, this.options.host.root, limit);
    line.classList.add("spent");
    return points;
  }

  /** Goes to the open question about a piece of work, or to the one which way to stop. */
  showQuestion(matches: (need: DenNeed) => boolean): boolean {
    const turn = this.openQuestions().find(({ ask }) => ask && matches(ask.need));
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
    for (const turn of this.turns) turn.destroy();
    this.turns = [];
    this.turnOf.clear();
    this.yourLines.clear();
    this.log.replaceChildren();
    const { state } = this.options.host.engine;
    for (const message of state.messages.slice(-2 * MOST_TURNS)) this.add(message, true);
    if (this.turns.length === 0) {
      const note = make("section", "turn here");
      note.append(make("p", "note", firstWords(state)));
      this.log.append(note);
      this.shown = null;
      return;
    }
    const turn = this.openQuestions()[0] ?? this.turns.at(-1);
    if (turn) this.show(turn, false);
    this.showThinking();
  }

  private hear(message: DenMessage): void {
    const yours = message.from === "you";
    const askedBefore = this.shown?.isOpenQuestion ?? false;
    const turn = this.add(message, false);
    if (yours) {
      this.keepLight();
      // You are talking about something: the wait for the question that is open begins again.
      this.returnToQuestion(READ_MS);
    }
    // Your own words and a question that must be answered now always come to the still point; other
    // news waits while a question is there or while somebody reads an earlier exchange.
    const urgent = yours || message.need?.kind === "stop";
    if (urgent || (!askedBefore && !this.scroll.browsing) || turn === this.shown) {
      if (turn !== this.shown) {
        const line = yours ? this.yourLines.get(message.id) : undefined;
        if (line) void this.rise(line, turn);
        this.show(turn);
      } else {
        // It joined the exchange that is on screen, perhaps with a question that needs more room.
        this.grew(turn);
      }
    }
    this.wakeUp();
  }

  private hearMore(message: DenMessage): void {
    const turn = this.turnOf.get(message.id);
    if (!turn?.speech) return;
    turn.setThinking(false);
    turn.speech.update(message);
    this.wakeUp();
  }

  private hearEnd(message: DenMessage): void {
    const turn = this.turnOf.get(message.id);
    if (!turn?.speech) return;
    turn.setThinking(false);
    turn.speech.update(message);
    turn.element.removeAttribute("aria-busy");
    if (message.need && message.answered === null) this.addAsk(turn, message.need);
    turn.ask?.show();
    this.grew(turn); // the answers need room as well
    if (turn === this.shown) this.options.composer.look();
    if (this.lit) this.keepLight();
    this.returnToQuestion(READ_MS);
  }

  private settleAsk(message: DenMessage): void {
    const turn = this.turnOf.get(message.id);
    if (!turn?.ask) return;
    const hadFocus = turn.ask.element.contains(document.activeElement);
    const { ask } = turn;
    ask.close();
    turn.ask = null;
    // Usually your answer becomes the next line of the conversation; if not, it is said here.
    this.after("answer", 700, () => {
      if (turn === this.shown && message.answered) ask.showAnswer(message.answered);
    });
    if (hadFocus) this.options.composer.focus();
    if (turn === this.shown) this.options.composer.look();
    this.returnToQuestion(2600);
  }

  /** Puts a message into its exchange: the orchestrator's first words after yours belong to them. */
  private add(message: DenMessage, still: boolean): Turn {
    const last = this.turns.at(-1);
    const joins = message.from === "den" && last && last.speech === null;
    const turn = joins ? last : this.newTurn();
    this.turnOf.set(message.id, turn);
    if (message.from === "you") {
      this.yourLines.set(message.id, turn.addYours(message.text));
    } else {
      const speech = new Speech({
        numberButton: this.options.numberButton,
        openLink: this.options.host.openLink,
        resized: () => this.grew(turn),
      });
      turn.addSpeech(speech);
      if (message.text) turn.setThinking(false);
      speech.update(message, still && !message.streaming);
      if (message.streaming) turn.element.setAttribute("aria-busy", "true");
      const open = message.need && message.answered === null ? message.need : null;
      if (open && (!message.streaming || open.kind === "stop")) {
        // Which way to stop must not wait for the end of the sentence.
        this.addAsk(turn, open).show();
      }
    }
    turn.settleHeight(true);
    return turn;
  }

  private addAsk(turn: Turn, need: DenNeed): Ask {
    if (turn.ask) return turn.ask;
    const { host, composer } = this.options;
    const ask = new Ask(need, {
      choose: async (optionId) => {
        await host.engine.choose(need.id, optionId);
        composer.focus();
      },
      failed: (reason) => composer.say(troubleText("That did not work.", reason)),
    });
    turn.addAsk(ask);
    return ask;
  }

  /** A question that is still open can get other answers, such as putting it off. */
  private refreshAsks(): void {
    for (const { id, need, answered } of this.options.host.engine.state.messages) {
      const ask = need && answered === null ? this.turnOf.get(id)?.ask : null;
      if (ask && need && ask.need !== need) ask.update(need);
    }
  }

  private newTurn(): Turn {
    // Only the first words of an empty conversation stand there.
    if (this.turns.length === 0 && !this.lookingBack) this.log.replaceChildren();
    const turn = new Turn();
    this.turns.push(turn);
    this.log.append(turn.element);
    if (this.turns.length > MOST_TURNS && !this.lookingBack) this.forget(this.turns.shift());
    return turn;
  }

  /** The first exchange on the page is reached: the ones before it, here or on the server. */
  private showEarlier(): void {
    const { engine } = this.options.host;
    const first = [...this.turnOf.keys()].find((id) => this.turnOf.get(id) === this.turns[0]);
    const before = engine.state.messages.findIndex((message) => message.id === first);
    if (before > 0)
      this.putBefore(engine.state.messages.slice(Math.max(0, before - 2 * MOST_TURNS), before));
    else if (engine.state.earlier) engine.loadEarlier();
  }

  /** Puts older messages before the rest; what is being read stays where it is on screen. */
  private putBefore(messages: DenMessage[]): void {
    const kept = this.turns;
    const [next] = kept;
    if (!next || messages.length === 0) return;
    const { log } = this;
    const reading = this.shown ?? next;
    const place = reading.element.offsetTop - log.scrollTop;
    this.lookingBack = true;
    this.turns = [];
    for (const message of messages) this.add(message, true);
    this.lookingBack = false;
    for (const turn of this.turns) next.element.before(turn.element);
    this.turns.push(...kept);
    for (const turn of this.turns) turn.settleHeight(true);
    log.scrollTop = reading.element.offsetTop - place;
  }

  private forget(turn: Turn | undefined): void {
    if (!turn) return;
    const height = turn.element.offsetHeight;
    turn.destroy();
    this.log.scrollTop -= height;
    for (const [id, other] of this.turnOf) {
      if (other !== turn) continue;
      this.turnOf.delete(id);
      this.yourLines.delete(id);
    }
  }

  private showThinking(): void {
    const last = this.turns.at(-1);
    if (!last) return;
    const { state } = this.options.host.engine;
    const silent = !state.messages.at(-1)?.text || state.messages.at(-1)?.from === "you";
    const waits = state.speaking && silent && (last.speech === null || !last.speech.done);
    last.setThinking(waits);
    if (last === this.shown && last.settleHeight(true) !== 0) this.hang();
  }

  // ---- which exchange is at the still point --------------------------------------------------

  private openQuestions = () => this.turns.filter((turn) => turn.isOpenQuestion);

  private show(turn: Turn, smoothly = true): void {
    if (turn !== this.shown) turn.ask?.appear();
    this.shown = turn;
    this.scroll.browsing = false;
    for (const other of this.turns) {
      const here = other === turn;
      other.element.classList.toggle("here", here);
      const ways = other.element.querySelectorAll<HTMLElement>(".number, a:not([aria-hidden])");
      for (const way of ways) way.tabIndex = here ? 0 : -1;
    }
    this.makeRoom();
    this.scroll.to(this.restingPlace(turn), smoothly);
    this.options.composer.look();
    this.hang();
  }

  /** An open question is read whole: while it is there, the conversation takes the room. Says so. */
  private makeRoom(): boolean {
    const { log, shown } = this;
    const room = roomFor(log, shown, this.options.sky.layout);
    if (room) for (const turn of this.turns) turn.settleHeight(true);
    return room;
  }

  /** The top of the exchange; for one taller than the view, its end, where it continues. */
  private restingPlace({ element }: Turn): number {
    const beyond = element.offsetHeight - this.log.clientHeight;
    return element.offsetTop + Math.max(0, beyond);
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
    const beyond = turn.element.offsetHeight > this.log.clientHeight + 2;
    // With another height every exchange has another place, also the one a scroll was on its way to.
    if ((beyond || resized) && !this.scroll.browsing)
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

  private returnToQuestion(after: number): void {
    this.after("question", after, () => {
      const { state } = this.options.host.engine;
      if (this.scroll.browsing || state.speaking || this.shown?.isOpenQuestion) return;
      // Nothing takes the place of what somebody is writing about.
      if (!this.options.composer.isEmpty) return this.returnToQuestion(READ_MS);
      const next = this.openQuestions()[0] ?? this.turns.at(-1);
      if (next && next !== this.shown) this.show(next);
    });
  }

  /** Scrolling by hand comes to rest on a whole exchange, unless that one is longer than the view. */
  private restOnExchange(): void {
    const at = this.log.scrollTop;
    const distance = (turn: Turn) => Math.abs(turn.element.offsetTop - at);
    const nearest = this.turns.reduce<Turn | null>(
      (best, turn) => (best === null || distance(turn) < distance(best) ? turn : best),
      null,
    );
    if (!nearest) return;
    if (nearest.element.offsetHeight <= this.log.clientHeight + 2) this.show(nearest);
    this.scroll.browsing = nearest !== this.turns.at(-1);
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
