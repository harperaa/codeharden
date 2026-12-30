import type { Tutorial, TutorialAnswerRequest } from "@codeden/contracts";
import { reasonFor } from "../live/reach";
import type { Rooms } from "../live/rooms";
import { createEmitter } from "../model/emitter";
import type {
  Addressee,
  DenDoing,
  DenEngine,
  DenMessage,
  DenNeed,
  DenState,
} from "../model/engine";
import { asksToResume, asksToStop, sameWords } from "../model/phrases";
import { ASKED_AGAIN, isAnswer, questionToRepeat } from "../model/typed";
import type { Pointed } from "../pointing";
import { type OpenQuestion, questionOf } from "./asks";
import { GuideTalk } from "./guide-talk";
import { asksToLeave, asksToStartOver, optionMeant } from "./phrases";
import { type GuideAct, type GuideOption, waysOut } from "./questions";
import { type GuideLine, linesOf, waitingFor } from "./script";

/** What the guide does to the outside world. */
export interface GuideActions {
  /** Sends the person's answer; resolves with the tutorial as it is then. */
  answer(request: TutorialAnswerRequest): Promise<Tutorial | null>;
  /** Opens a page beside the question. Says why when there is nothing to open. */
  open(what: Extract<GuideAct, { do: "open" }>["what"], t: Tutorial): string | null;
}

/** Someone who comes back after this long is told what is being waited for. */
const AWAY_MS = 2 * 60_000;

/** The line a question becomes once it is answered (`OpenQuestion.id`). */
const lineOf = (questionId: string) => questionId.split("~")[0] ?? questionId;

/** While the guide is about to say more, or an answer to it is on its way. */
const GUIDE_THINKS: DenDoing = {
  who: "chat",
  act: "think",
  label: "One moment",
  detail: null,
  since: null,
};

/** Why an answer that was given on top of another isn't sent. */
const ONE_AT_A_TIME = "Your last answer is still on its way.";

/**
 * The Den's engine with the guide of the tutorial in its conversation (§13). Everything about the
 * factories and the orchestrator is the live engine's and passes straight through; this adds what
 * the guide says and asks, marked as the guide's (`DenMessage.guide`), and takes the answers to it.
 * Without a tutorial it adds nothing.
 */
export class GuidedEngine implements DenEngine {
  readonly state: DenState;
  destroyed = false;
  private readonly emitter = createEmitter();
  private readonly talk: GuideTalk;
  private tutorial: Tutorial | null = null;
  /** What the guide asks, on screen or about to be; and its message once it is there. */
  private question: OpenQuestion | null = null;
  private asked: DenMessage | null = null;
  /** Answers on their way: one at a time, and leaving on top of it. */
  private answering = 0;
  private leaving: Promise<void> | null = null;
  /** The live engine is doing what it was told, and has its own word to say about it first. */
  private others = 0;
  /** What came of it for the tutorial, meanwhile. */
  private held: Tutorial | null = null;
  private readonly offs: (() => void)[];

  constructor(
    readonly inner: Rooms,
    private readonly actions: GuideActions,
  ) {
    this.talk = new GuideTalk(inner, this.emitter, () => this.askNext());
    const { talk } = this;
    const isBusy = () => this.answering > 0 || talk.underway || this.tutorial?.busy === true;
    // The inner state, always as it is now, with the guide's words among the messages.
    this.state = new Proxy(inner.state, {
      get: (state, field: keyof DenState) => {
        if (field === "messages") return talk.messages;
        if (field === "speaking") return state.speaking || isBusy();
        if (field === "doing") return state.doing ?? (isBusy() ? GUIDE_THINKS : null);
        return state[field];
      },
    });
    inner.saidElsewhere = (itemId) => talk.shownFor(itemId)?.id ?? null;
    inner.waysOn = (need) => this.waysOutOf(need).map(({ act: _act, ...option }) => option);
    this.offs = [
      inner.on("said", () => this.repeat()),
      inner.on("message", () => queueMicrotask(() => this.repeat())),
      inner.on("answered", () => queueMicrotask(() => this.repeat())),
    ];
  }

  on: DenEngine["on"] = (name, listen) => {
    const offs = [this.inner.on(name, listen), this.emitter.on(name, listen)];
    return () => {
      for (const off of offs) off();
    };
  };
  subscribe: DenEngine["subscribe"] = (listen) => {
    const offs = [this.inner.subscribe(listen), this.emitter.subscribe(listen)];
    return () => {
      for (const off of offs) off();
    };
  };
  now = () => this.inner.now();
  work = (id: string) => this.inner.work(id);
  loadEarlier = () => this.inner.loadEarlier();
  recall = (needId: string) => this.inner.recall(needId);
  get room(): object {
    return this.inner.room;
  }
  askStop = () => this.inner.askStop();
  stop = (how: "drain" | "now") => this.pass(this.inner.stop(how));
  resume = () => this.pass(this.inner.resume());

  /** Waits with the guide until the live engine has done it and said so. */
  private async pass(done: Promise<void>): Promise<void> {
    this.others += 1;
    try {
      await done;
    } finally {
      this.others -= 1;
      const { held } = this;
      if (this.others === 0 && held && !this.destroyed) {
        this.held = null;
        this.take(held);
      }
    }
  }

  /** The control the guide's last words are about, once they are on screen. */
  get pointed(): Pointed | null {
    const t = this.tutorial;
    if (t?.status !== "active" || t.problem) return null;
    if (t.step === "stop") {
      const line = linesOf(t).at(-1);
      const isChoosing = this.inner.state.messages.some(
        (m) => m.need?.kind === "stop" && m.answered === null,
      );
      return line && this.talk.shownFor(line.id) && !isChoosing ? "stop" : null;
    }
    if (!this.asked) return null;
    return t.step === "dark" ? "dark" : t.step === "leave" ? "full-app" : null;
  }

  destroy(): void {
    this.destroyed = true;
    for (const off of this.offs) off();
    this.inner.saidElsewhere = null;
    this.inner.waysOn = null;
    this.talk.destroy();
    this.emitter.clear();
  }

  // ---- what the server says ------------------------------------------------------------------

  /** Takes in the tutorial as it is now. One that ended before this visit has nothing to say. */
  take(tutorial: Tutorial | null): void {
    const was = this.tutorial;
    const follows = was !== null && was.id === tutorial?.id;
    if (!tutorial || (!follows && tutorial.status !== "active")) return;
    if (this.others > 0) {
      this.held = tutorial;
      return;
    }
    this.tutorial = tutorial;
    this.question = questionOf(tutorial);
    const lines = this.history(linesOf(tutorial));
    if (was === null && lines.length > 0) this.catchUp(tutorial, lines);
    else {
      this.talk.tell(lines);
      if (follows && was.status === "active" && tutorial.status === "left") this.putAside(tutorial);
    }
    this.closeOld();
    if (!this.talk.underway) this.askNext();
    this.emitter.changed();
  }

  /** Everything said so far, without the line of the question that is open now. */
  private history(lines: GuideLine[]): GuideLine[] {
    const asks = this.question && lineOf(this.question.id);
    return lines.filter((line) => line.id !== asks);
  }

  /** What was said before this page opened: shown as it is, never played again. */
  private catchUp(t: Tutorial, lines: GuideLine[]): void {
    this.emitter.silently(() => {
      // Its word on how things stand would only be in between, and "nothing waits on you" untrue.
      const opening = this.inner.state.messages.at(-1);
      if (opening?.id.startsWith("here-") && opening.from === "den" && !opening.need)
        this.talk.leaveOut(opening);
      this.talk.recall(lines);
      const last = Date.parse(t.moments.at(-1)?.at ?? t.updatedAt);
      const waiting = waitingFor(t);
      if (waiting && !this.question && this.now() - last > AWAY_MS) this.talk.say(waiting);
      if (this.question) this.ask(this.question);
    });
    this.emitter.emit("reset", {});
  }

  private putAside(t: Tutorial): void {
    const project = this.inner.state.projects.find((p) => p.id === t.projectId);
    const runs = project && !project.killSwitch;
    this.talk.say(
      `The tutorial is put aside, just as it is. You can carry on from the cog.${runs ? " The factory itself keeps running; say stop to stop it." : ""}`,
    );
  }

  // ---- what the guide asks -------------------------------------------------------------------

  private ask(question: OpenQuestion): void {
    const { id, text, options } = question;
    const need: DenNeed = {
      id,
      kind: "question",
      workId: null,
      question: text,
      detail: null,
      options: options.map(({ act, ...option }) => ({
        ...option,
        ...(act.do === "open" ? { opens: true } : {}),
      })),
      freeText: question.write !== undefined,
    };
    this.asked = this.talk.ask(lineOf(id), text, need);
  }

  private askNext(): void {
    if (this.answering > 0 || this.asked || !this.question) return;
    this.ask(this.question);
    this.emitter.changed();
  }

  /** A question that isn't asked any more, answered on another device or settled by itself. */
  private closeOld(): void {
    if (!this.asked || this.asked.need?.id === this.question?.id) return;
    this.close("Settled");
  }

  private close(label: string): void {
    const { asked } = this;
    this.asked = null;
    if (!asked) return;
    asked.answered = label;
    this.emitter.emit("answered", { message: asked });
  }

  /** The same question again, as the last thing on screen. */
  private repeat(text?: string): void {
    const { asked, question } = this;
    if (!asked || !question || this.inner.state.speaking) return;
    if (!text && questionToRepeat(this.state.messages) !== asked) return;
    this.close(ASKED_AGAIN);
    this.ask(text ? { ...question, text } : question);
    this.emitter.changed();
  }

  /** The Den asks about the tutorial's work that stopped, and the guide adds its ways out. */
  private waysOutOf({ workId }: Pick<DenNeed, "workId">): GuideOption[] {
    const { tutorial } = this;
    const work = workId ? this.inner.work(workId) : undefined;
    const stopped = work?.raw.stage === "failed" || work?.raw.stage === "escalated";
    const isIts = tutorial?.status === "active" && work?.projectId === tutorial.projectId;
    return stopped && isIts ? waysOut(tutorial) : [];
  }

  // ---- what the person answers ---------------------------------------------------------------

  async choose(needId: string, optionId: string): Promise<void> {
    if (!this.asked || this.asked.need?.id !== needId) {
      const need = this.inner.state.messages.findLast((m) => m.need?.id === needId)?.need;
      const out = need && this.waysOutOf(need).find((o) => o.id === optionId);
      if (out) return this.act(out.act, out.label);
      return this.pass(this.inner.choose(needId, optionId));
    }
    const option = this.question?.options.find((o) => o.id === optionId);
    if (option) await this.act(option.act, option.label);
  }

  async send(raw: string, to: Addressee): Promise<void> {
    const text = raw.trim();
    if (!text) return;
    const { asked, question, tutorial } = this;
    const needId = to === "orchestrator" ? null : to.need;
    const mine = needId !== null && asked?.need?.id === needId ? asked.need : null;
    // The live engine knows nothing of the guide's questions: what they don't take is chat.
    const beyond: Addressee = mine ? "orchestrator" : to;
    const { stopped, draining, projects } = this.inner.state;
    if (asksToStop(text)) return this.pass(this.inner.send(raw, beyond));

    // Only words said to a question can pick one of its answers.
    const own = mine && question ? optionMeant(question, text) : this.wayOutSaid(needId, text);
    if (own) return this.act(own.act, text);
    const isHeld = tutorial?.problem?.kind === "stopped_elsewhere";
    const goStarts = stopped || draining || projects.some((p) => p.stoppedInDen);
    if (asked && isHeld && !goStarts && asksToResume(text)) {
      // Nothing here for "go" to start, and why is what the guide's question says.
      this.talk.hear(text);
      this.repeat(asked.text);
      return;
    }
    if ((stopped || draining) && asksToResume(text)) {
      // Said to a factory the Den stopped, "go" is the answer to what the guide just asked. It
      // starts no other, and then the question stays.
      const { step, problem } = tutorial ?? {};
      if (step === "stopped" && !problem) this.close(text);
      return this.pass(this.inner.send(raw, beyond));
    }
    if (tutorial?.status === "active") {
      if (asksToLeave(text)) return this.end(tutorial, "leave", text);
      // "Start over" alone can be about anything, unless it is said to the guide.
      const isMeant = mine !== null || /\btutorial\b/i.test(text);
      if (isMeant && asksToStartOver(text) && tutorial.step !== "offer")
        return this.end(tutorial, "start_over", text);
    }

    if (!mine || !question?.write || !isAnswer(mine, text))
      return this.pass(this.inner.send(raw, beyond));
    const answer = question.write(text);
    if ("problem" in answer) {
      this.talk.hear(text);
      this.repeat(answer.problem);
    } else await this.act({ do: "answer", answer }, text);
  }

  /** One of the guide's ways out of a question that the Den asks, by its own words. */
  private wayOutSaid(needId: string | null, text: string): GuideOption | undefined {
    const need = this.inner.state.messages.findLast(
      (m) => m.need?.id === needId && m.answered === null,
    )?.need;
    return need ? this.waysOutOf(need).find((o) => sameWords(o.label, text)) : undefined;
  }

  private async act(act: GuideAct, said: string): Promise<void> {
    const t = this.tutorial;
    if (!t) return;
    if (act.do === "open") {
      const trouble = this.actions.open(act.what, t);
      if (trouble) this.repeat(trouble);
      return;
    }
    if (act.do === "resume") {
      this.close(said);
      this.talk.hear(said);
      return this.resume();
    }
    await this.answer(t, act.answer, said);
    if (act.do === "hand_over") await this.inner.send(act.say, "orchestrator");
  }

  /** Leaving never waits behind another answer, as stopping never does. Asked twice, it is one. */
  private async answer(
    t: Tutorial,
    answer: TutorialAnswerRequest["answer"],
    said: string,
  ): Promise<void> {
    if (answer.do === "leave") {
      this.leaving ??= this.give(t, answer, said).finally(() => {
        this.leaving = null;
      });
      return this.leaving;
    }
    if (this.answering > 0) throw new Error(ONE_AT_A_TIME);
    await this.give(t, answer, said);
  }

  /**
   * Shows the answer at once and sends it. One that doesn't get through was never given: it throws,
   * so whoever said it gets the words back with the reason, and the question is open again.
   */
  private async give(
    t: Tutorial,
    answer: TutorialAnswerRequest["answer"],
    said: string,
  ): Promise<void> {
    const { asked } = this;
    this.answering += 1;
    this.close(said);
    const echo = this.talk.hear(said);
    this.emitter.changed();
    try {
      const now = await this.actions.answer({ tutorialId: t.id, step: t.step, answer });
      // What came of it can arrive after the person has left meanwhile.
      const { tutorial } = this;
      const isOld =
        now?.id === tutorial?.id && (now?.updatedAt ?? "") < (tutorial?.updatedAt ?? "");
      if (!isOld) this.take(now);
    } catch (error) {
      this.talk.takeBack(echo);
      this.reopen(asked);
      this.emitter.emit("reset", {});
      throw reasonFor(error);
    } finally {
      this.answering -= 1;
      this.talk.settled(echo);
      if (!this.talk.underway) this.askNext();
      this.emitter.changed();
    }
  }

  /** The question waits for its answer again, unless another one is asked by now. */
  private reopen(asked: DenMessage | null): void {
    if (!asked) return;
    const isAsked = !this.asked && asked.need?.id === this.question?.id;
    asked.answered = isAsked ? null : "Settled";
    if (isAsked) this.asked = asked;
  }

  private async end(t: Tutorial, how: "leave" | "start_over", said: string): Promise<void> {
    await this.answer(t, { do: how }, said);
  }
}
