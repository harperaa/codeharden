import type { DenMessage } from "../model/engine";
import { ASKED_AGAIN, isAnswer, questionToRepeat } from "../model/typed";
import { AskQueue } from "./ask-queue";
import type { Conversation } from "./conversation";
import { LATER, type LiveNeed, type NeedCall, optionSaid } from "./needs";
import type { Picture } from "./picture";
import type { LiveActions } from "./ports";

/** What the questions need of the engine around them. */
export interface QuestionsHost {
  picture: Picture;
  actions: Pick<LiveActions, "call" | "open" | "refresh">;
  now(): number;
  /** Whether the orchestrator is in a turn. */
  isInTurn(): boolean;
  /** Something changed: tell whoever renders. */
  settle(): void;
  /** An answer didn't get through: puts back what it changed, and gives the reason to throw. */
  undone(message: DenMessage, error: unknown): Error;
}

/**
 * What waits on the person, in the conversation: one question at a time, the oldest first, with
 * its answers, whether they are pressed or typed.
 */
export class Questions {
  readonly queue = new AskQueue();

  constructor(
    private readonly talk: Conversation,
    private readonly on: QuestionsHost,
  ) {}

  /** Asks the oldest thing that waits, one at a time, and closes what was settled elsewhere. */
  askNext(): void {
    for (const message of this.talk.messages) {
      const { need } = message;
      if (!need || need.kind === "stop" || message.answered !== null) continue;
      const now = this.queue.current(need);
      if (now) message.need = now;
      else this.talk.answered(message, "Settled");
    }
    this.repeatQuestion();
    if (this.talk.asking("need") || this.talk.asking("stop")) return;
    const next = this.queue.next(this.on.now());
    if (next) this.talk.say(next.said, next);
  }

  /** After a reply to something else, the open question is the last thing on screen again. */
  private repeatQuestion(): void {
    if (this.on.isInTurn() || this.talk.underway || this.talk.asking("stop")) return;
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
    if (call?.do === "open") {
      this.on.actions.open(call.page);
      this.putOff(need, "Opened");
    } else if (call) await this.answer(need, call, option.label);
  }

  /** Settles a need with `call`, shown at once. Throws if it doesn't get through. */
  private async answer(
    need: LiveNeed,
    call: Exclude<NeedCall, { do: "open" }>,
    said: string,
  ): Promise<void> {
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
