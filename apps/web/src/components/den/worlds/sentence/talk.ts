import { wholeText } from "../../model/documents";
import type { DenMessage } from "../../model/engine";
import { asksToResume, asksToStop, stopChoice } from "../../model/phrases";
import { THINKING } from "./compose";
import type { Director } from "./director";
import { isReply } from "./needs";

/** A long reply stays for at least this long after every touch. */
const TOUCHED_MS = 30_000;
/** One that asks something back waits this long for its answer. */
const ANSWER_MS = 3 * 60_000;
const ASKS_BACK = /\?["')\]*_\s]*$/;
/** What leads somewhere stays long enough to be pressed. */
const LINKED_MS = 12_000;
/** How long your words stay when nothing answers them. */
const UNANSWERED_MS = 4200;
/** What is said to the Den itself it answers this soon. */
const AT_ONCE_MS = 1500;
/** What was there when the page opened is news for this long. */
const NEWS_MS = 15 * 60_000;

/**
 * How long something said has the page. A reply gets about as long as no question may take its
 * place (`live/reading.ts`); what CodeDen says itself is short, and its next line may already wait.
 */
function stayOf(message: DenMessage): number {
  const text = wholeText(message);
  if (!isReply(message)) {
    const reading = 1200 + text.split(/\s+/).length * 200;
    return message.links?.length ? Math.max(LINKED_MS, reading) : reading;
  }
  if (ASKS_BACK.test(text)) return ANSWER_MS;
  return Math.min(90_000, Math.max(6000, 3000 + text.length * 65));
}

/** Whether what the Den says by itself answers these words of yours, and isn't just news. */
function answersYou({ at }: DenMessage, you: DenMessage): boolean {
  const { text } = you;
  const isForTheDen = asksToStop(text) || asksToResume(text) || stopChoice(text, true) !== null;
  return isForTheDen || at - you.at < AT_ONCE_MS;
}

/**
 * The exchange that has the page: what you said, and what it answers. It stays as long as it takes
 * to read, and then the page goes back to the factory; everything said is kept (`reader.tsx`).
 */
export class Talk {
  you: DenMessage | null = null;
  den: DenMessage | null = null;
  /** It is thinking, and has been for long enough to show it. */
  isThinking = false;
  /** The reply that was read while it was written. */
  streamedId: string | null = null;
  /** What came while something else was still being read, or before the reply it isn't. */
  private unread: DenMessage[] = [];
  /** What has had its time on the page, or was left for something else. */
  private readonly done = new Set<string>();
  /** Until when what is on the page stays, on the page's own clock. */
  private until = 0;
  private readonly openedAt: number;

  constructor(private readonly director: Director) {
    this.openedAt = director.engine.now();
  }

  get isOn(): boolean {
    return this.you !== null || this.den !== null;
  }

  /** What you said is on the page at once, before the engine has taken it. */
  youSaid(message: DenMessage): void {
    const { director } = this;
    this.clear();
    this.you = message;
    director.moments.end();
    director.moments.lastWord = null;
    director.opened = null;
    director.isPast = false;
    this.stay(UNANSWERED_MS);
    director.after(THINKING, 900, () => this.think());
    director.turn(true);
  }

  denSaid(message: DenMessage): void {
    const { director, you } = this;
    if (message.need) {
      this.clear();
      director.turn(true);
      return;
    }
    if (director.moments.takes(message)) return;
    // News that comes before the reply would pass for it under your words.
    const isAside = you !== null && !isReply(message) && !answersYou(message, you);
    if (director.isAfter("moment") || this.den || isAside) {
      this.unread.push(message);
      return;
    }
    director.opened = null;
    this.take(message);
    director.turn(true);
  }

  /** It has the page from now on. */
  private take(message: DenMessage): void {
    const { director } = this;
    this.den = message;
    this.isThinking = false;
    this.streamedId = message.streaming ? message.id : null;
    director.cancel("talk");
    director.cancel(THINKING);
    if (!message.streaming) this.stay(stayOf(message));
  }

  /** The reply is all there. */
  complete(message: DenMessage): void {
    if (this.den !== message) return;
    this.stay(stayOf(message));
    this.director.turn(true);
  }

  private stay(ms: number): void {
    this.until = performance.now() + ms;
    this.director.after("talk", ms, () => this.end());
  }

  /** Someone is reading a long reply: it stays. */
  keepReading(): void {
    if (!this.den || this.den.streaming) return;
    this.stay(Math.max(TOUCHED_MS, this.until - performance.now()));
  }

  /** What was behind a draft, or on a page that nobody could see, is on the page only now. */
  goOn(): void {
    if (this.den) this.complete(this.den);
    else if (this.you) this.stay(UNANSWERED_MS);
  }

  /** The page goes back to the factory, or on to the next reply. */
  end(): void {
    const { director } = this;
    // Its time counts once it can be seen (`goOn`).
    if (director.isCovered) return;
    // It is still thinking: your words stay until there is an answer.
    if (this.you && !this.den && director.engine.state.speaking) {
      this.stay(1500);
      return;
    }
    const { unread } = this;
    this.unread = [];
    this.clear();
    const next = unread.shift();
    this.unread = unread;
    if (next) this.denSaid(next);
    else director.turn(true);
  }

  /** The person is done with it, whatever it is waiting for. */
  leave(): void {
    if (this.den) this.end();
    else {
      this.clear();
      this.director.turn(true);
    }
  }

  clear(): void {
    for (const message of [this.den, ...this.unread]) if (message) this.done.add(message.id);
    this.forget();
  }

  private forget(): void {
    this.you = this.den = null;
    this.isThinking = false;
    this.streamedId = null;
    this.unread = [];
    this.director.cancel("talk");
    this.director.cancel(THINKING);
  }

  /**
   * The conversation was replaced, or comes back on screen: what was said last has the page (again)
   * if it can't have been read yet, and so do your own words while they wait for an answer.
   */
  restore(): void {
    const { engine } = this.director;
    const { messages, speaking } = engine.state;
    this.forget();
    const at = messages.findLastIndex((m) => m.from === "you" || m.need !== null || isReply(m));
    const last = messages[at];
    if (!last || last.need) return;
    if (last.from === "you") {
      if (speaking) this.youSaid(last);
      return;
    }
    const isNews = last.at >= Math.min(this.openedAt, engine.now() - NEWS_MS);
    if (this.done.has(last.id) || !isNews) return;
    const before = messages[at - 1];
    if (before?.from === "you") this.you = before;
    this.take(last);
  }

  private think(): void {
    const { director } = this;
    if (!this.you || this.den?.text) return;
    const isThinking = director.engine.state.speaking;
    if (isThinking !== this.isThinking) {
      this.isThinking = isThinking;
      director.turn(true);
    }
    if (isThinking) director.stage.press.strike(THINKING, 0.45);
    director.after(THINKING, isThinking ? 1500 : 600, () => this.think());
  }
}
