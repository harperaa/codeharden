import type { DenMessage } from "../../../model/engine";
import { make } from "../page";
import type { Ask } from "./ask";
import type { Speech } from "./speech";

/** One exchange: what you said, if you did, and what was said to it. */
export class Turn {
  readonly element = make("section", "turn");
  readonly body = make("div", "exchange");
  /** What you said in it. */
  said: DenMessage | null = null;
  /** What was said last in it. */
  speech: Speech | null = null;
  /** What stands above that: whoever asks may have explained it first. */
  private readonly before: Speech[] = [];
  ask: Ask | null = null;
  /** It holds only something the Den said by itself, between what you said and the reply. */
  isAside = false;
  /** Whether it has been at the still point. */
  isSeen = false;
  private height = 0;

  /** `isOld`: it was there already when the page was built, so it is read from its beginning. */
  constructor(readonly isOld: boolean) {
    this.element.append(this.body);
  }

  addYours(message: DenMessage): HTMLElement {
    this.said = message;
    const line = make("p", "you", message.text);
    this.body.append(line);
    return line;
  }

  addSpeech(speech: Speech): void {
    if (this.speech) this.before.push(this.speech);
    this.speech = speech;
    this.body.append(speech.element);
  }

  addAsk(ask: Ask): void {
    this.ask = ask;
    this.body.append(ask.element);
  }

  get isOpenQuestion(): boolean {
    return this.ask !== null;
  }

  /** The exchange is centred, so a new line moves what stands above it: gently, not with a jump. */
  settleHeight(still: boolean): number {
    const height = this.body.offsetHeight;
    const grown = height - this.height;
    const first = this.height === 0;
    this.height = height;
    if (first || still || grown === 0) return 0;
    this.body.animate([{ transform: `translateY(${grown / 2}px)` }, { transform: "none" }], {
      duration: 460,
      easing: "cubic-bezier(.3, 0, .15, 1)",
      composite: "add",
    });
    return grown;
  }

  destroy(): void {
    for (const speech of [...this.before, this.speech]) speech?.destroy();
    this.ask?.destroy();
    this.element.remove();
  }
}
