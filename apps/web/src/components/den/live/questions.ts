import type { DenMessage } from "../model/engine";
import { ASKED_AGAIN, isAnswer, questionToRepeat, SETTLED } from "../model/typed";
import { AskQueue } from "./ask-queue";
import type { Conversation } from "./conversation";
import { LATER, type LiveNeed, optionSaid, type SettlingCall } from "./needs";
import type { Picture } from "./picture";
import type { LiveActions } from "./ports";
import { Reading } from "./reading";

/** A reply that takes longer than this no longer keeps the next question waiting. */
const REPLY_MS = 2 * 60_000;

/** What the questions need of the engine around them. */
export interface QuestionsHost {
  picture: Picture;
  actions: Pick<LiveActions, "call" | "open" | "refresh">;
  now(): number;
  /** Whether whoever one talks to is in a turn that is for the person. */
  isInTurn(): boolean;
  /** Something changed: tell whoever renders. */
  settle(): void;
  /** The reply on screen has been read: what waited behind it can come. */
  read(): void;
  /** An answer didn't get through: puts back what it changed, and gives the reason to throw. */
  undone(message: DenMessage, error: unknown): Error;
}

/**
 * What waits on the person, in the conversation: one question at a time, the oldest first, with
 * its answers, whether they are pressed or typed.
 */
export class Questions {
  readonly queue = new AskQueue();
  /** The reply on screen, which no question covers before it can have been read. */
  readonly reading: Reading;

  constructor(
    private readonly talk: Conversation,
    private readonly on: QuestionsHost,
  ) {
    this.reading = new Reading(() => on.read());
  }

  destroy(): void {
    this.reading.destroy();
  }

  /** Asks the oldest thing that waits, one at a time, and closes what was settled elsewhere. */
  askNext(): void {
    for (const message of this.talk.messages) {
      const { need } = message;
      if (!need || need.kind === "stop" || message.answered !== null) continue;
      const current = this.queue.current(need);
      if (current) message.need = current;
      else this.talk.answered(message, "Settled");
    }
    const now = this.on.now();
    const isRead = !this.reading.isOn(this.talk.messages, now);
    if (this.talk.asking("stop")) return;
    const next = this.queue.next(now);
    const open = this.talk.asking("need");
    const isDue = next && (next.asker === null || next.id === this.queue.wanted);
    if (next && isDue && next.id !== open?.need?.id) {
      // They can't go on before that is answered, whatever else waits; or it was asked for.
      if (open) this.talk.answered(open, ASKED_AGAIN);
      this.talk.say(next.said, next);
      return;
    }
    if (!isRead) return;
    const isAnswering = this.on.isInTurn() || this.talk.underway;
    if (!isAnswering) this.repeatQuestion();
    if (!next || this.talk.asking("need")) return;
    // Whoever has just said something sees the answer to that first.
    const said = this.talk.messages.findLast((m) => m.from === "you");
    if (isAnswering && said && now - said.at < REPLY_MS) return;
    this.talk.say(next.said, next);
  }

  /** Whether what one was told last is still being read. */
  get isReading(): boolean {
    return this.reading.isOn(this.talk.messages, this.on.now());
  }

  /** The person wants to see this question now, whatever else is on screen. */
  recall(needId: string): void {
    if (!this.queue.find(needId) || this.talk.asking("need")?.need?.id === needId) return;
    this.queue.want(needId);
    this.askNext();
    this.on.settle();
  }

  /** What whoever one talks to waits for, so that nothing else said to them would be heard. */
  get theirs(): LiveNeed | undefined {
    return this.queue.waiting.find((n) => n.asker === null && !n.loading);
  }

  /** After a reply to something else, the open question is the last thing on screen again. */
  private repeatQuestion(): void {
    const open = questionToRepeat(this.talk.messages);
    if (!open?.need) return;
    this.talk.answered(open, ASKED_AGAIN);
    this.talk.say(open.text, open.need);
  }

  /** It still waits, and its work still shows it; the conversation goes on to the next thing. */
  private putOff(need: LiveNeed, said: string): void {
    this.queue.putOff(need.id, this.on.now());
    const asked = this.talk.asking("need");
    if (asked?.need?.id === need.id) this.talk.answered(asked, said);
    this.askNext();
    this.on.settle();
  }

  /** An answer was pressed. */
  async choose(needId: string, optionId: string): Promise<void> {
    const need = this.queue.find(needId);
    if (need && optionId === LATER.id) return this.putOff(need, LATER.label);
    const option = need?.options.find((o) => o.id === optionId);
    if (!need || !option) return;
    const call = need.calls[option.id];
    // It stays the question on screen: looking at something answers nothing.
    if (call?.do === "open") this.on.actions.open(call.page, need);
    else if (call) await this.answer(need, call, option.label);
  }

  /** It was decided in the window that an option opened (`window/`). */
  async decide(needId: string, call: SettlingCall, said: string): Promise<void> {
    const need = this.queue.find(needId);
    if (!need) throw new Error(SETTLED);
    await this.answer(need, call, said);
  }

  /** Settles a need with `call`, shown at once. Throws if it doesn't get through. */
  private async answer(need: LiveNeed, call: SettlingCall, said: string): Promise<void> {
    if (this.queue.isSettling(need.id)) return;
    this.queue.settle(need.id);
    const open = this.talk.asking("need");
    const asked = open?.need?.id === need.id ? open : undefined;
    const message = this.talk.hear(said);
    if (asked) this.talk.answered(asked, said);
    this.on.picture.settled(need.workId, this.queue.waiting.length);
    this.on.settle();
    try {
      await this.on.actions.call(call);
    } catch (error) {
      this.queue.reopen(need.id);
      if (asked) asked.answered = null;
      throw this.on.undone(message, error);
    } finally {
      this.on.actions.refresh();
    }
    this.askNext();
    this.on.settle();
  }

  /** What the text does when it is one of the question's own answers; null when it isn't. */
  picks(need: LiveNeed, text: string): (() => Promise<void>) | null {
    const asked = this.talk.asking("need")?.need;
    const option = optionSaid(asked?.id === need.id ? asked : need, text);
    if (option === LATER.id)
      return async () => {
        this.talk.hear(text);
        this.putOff(need, LATER.label);
      };
    const call = option ? need.calls[option] : undefined;
    return call && call.do !== "open" ? () => this.answer(need, call, text) : null;
  }

  /** Whether the text was an answer in the person's own words. */
  async write(need: LiveNeed, text: string): Promise<boolean> {
    if (!need.write || !isAnswer(need, text)) return false;
    const written = need.write(text);
    if ("problem" in written) {
      this.talk.hear(text);
      this.talk.say(written.problem);
      this.on.settle();
    } else if (written.do !== "open") await this.answer(need, written, text);
    return true;
  }
}
