import type { DenMessage } from "../../model/engine";
import { THINKING } from "./compose";
import type { Director } from "./director";
import { readReply } from "./reply";

/**
 * The exchange that has the page: what you said, and what it answers. It stays as long as it takes
 * to read, and then the page goes back to the factory; everything said is kept (`reader.tsx`).
 */
const readingTime = (text: string) => 1200 + text.split(/\s+/).length * 200;
/** A long reply is left alone for at least this long, and again after every touch. */
const LONG_MS = 20_000;
/** How long your words stay when nothing answers them. */
const UNANSWERED_MS = 4200;

export class Talk {
  you: DenMessage | null = null;
  den: DenMessage | null = null;
  /** It is thinking, and has been for long enough to show it. */
  isThinking = false;
  /** The reply that was read while it was written. */
  streamedId: string | null = null;
  /** Replies that came while another one was still being read. */
  private unread: DenMessage[] = [];

  constructor(private readonly director: Director) {}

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
    director.after("talk", UNANSWERED_MS, () => this.end());
    director.after(THINKING, 900, () => this.think());
    director.turn(true);
  }

  denSaid(message: DenMessage): void {
    const { director } = this;
    if (message.need) {
      this.clear();
      director.turn(true);
      return;
    }
    if (director.moments.takes(message)) return;
    if (director.isAfter("moment") || this.den) {
      this.unread.push(message);
      return;
    }
    this.den = message;
    this.isThinking = false;
    this.streamedId = message.streaming ? message.id : null;
    director.opened = null;
    director.cancel("talk");
    director.cancel(THINKING);
    if (message.streaming) director.turn(true);
    else this.complete(message);
  }

  /** The reply is all there. */
  complete(message: DenMessage): void {
    const { director } = this;
    if (this.den !== message) return;
    const isLong = readReply(message).body !== null;
    let stay = readingTime(message.text) + (this.you ? 500 : 0);
    if (isLong) stay = Math.max(LONG_MS, stay * 1.4);
    // A question that waits shortens the pause after a reply, not the reply.
    else if (director.composer.asking) stay = Math.min(stay, 4000);
    director.after("talk", stay, () => this.end());
    director.turn(true);
  }

  /** Someone is reading a long reply: it stays. */
  keepReading(): void {
    if (this.den && !this.den.streaming)
      this.director.after("talk", LONG_MS * 1.5, () => this.end());
  }

  /** The page goes back to the factory, or on to the next reply. */
  end(): void {
    const { director } = this;
    // It is still thinking: your words stay until there is an answer.
    if (this.you && !this.den && director.engine.state.speaking) {
      director.after("talk", 1500, () => this.end());
      return;
    }
    const [next, ...others] = this.unread;
    this.clear();
    this.unread = others;
    if (next) this.denSaid(next);
    else director.turn(true);
  }

  clear(): void {
    this.you = this.den = null;
    this.isThinking = false;
    this.streamedId = null;
    this.unread = [];
    this.director.cancel("talk");
    this.director.cancel(THINKING);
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
