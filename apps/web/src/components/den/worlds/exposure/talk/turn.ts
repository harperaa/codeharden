import { make } from "../page";
import type { Ask } from "./ask";
import type { Speech } from "./speech";

/** One exchange: what you said, if you did, and what the orchestrator said to it. */
export class Turn {
  readonly element = make("section", "turn");
  readonly body = make("div", "exchange");
  private yours: HTMLElement | null = null;
  private thinking: HTMLElement | null = null;
  speech: Speech | null = null;
  ask: Ask | null = null;
  private height = 0;

  constructor() {
    this.element.append(this.body);
  }

  addYours(text: string): HTMLElement {
    this.yours = make("p", "you", text);
    this.body.append(this.yours);
    return this.yours;
  }

  addSpeech(speech: Speech): void {
    this.setThinking(false);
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

  /** Between your message and the first words of the reply, once that takes a moment. */
  setThinking(thinking: boolean): void {
    if (thinking === (this.thinking !== null)) return;
    this.thinking?.remove();
    this.thinking = thinking ? make("p", "thinking", "Thinking") : null;
    if (this.thinking) this.body.append(this.thinking);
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
    this.speech?.destroy();
    this.ask?.destroy();
    this.element.remove();
  }
}
