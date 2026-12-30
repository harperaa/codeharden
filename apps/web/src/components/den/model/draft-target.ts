import { SETTLE_MS } from "./answer-guard";
import type { Addressee, DenMessage, DenNeed } from "./engine";
import { asksToStop, stopChoice } from "./phrases";
import { onceBack } from "./trouble";

/**
 * Whom a draft is for. That is decided when somebody begins to write, by the question they see
 * then, and never by one that arrives while they are writing: words must not settle a question
 * that was not there when they were written. Once a person has been told whom it is for, it goes
 * there and nowhere else. A draft is begun when the field was empty, or when all of it is replaced.
 */
interface Draft {
  text: string;
  /** The question it is for; null is the orchestrator. */
  to: DenNeed | null;
  told: Told | null;
  /** Why it is in the field again: it didn't get through. */
  trouble: string | null;
  /** The question which way to stop that was open already when it was begun. */
  stop: string | null;
}

/**
 * What a person was told about a draft. `answer`: it is for the question on screen now. `beside`:
 * for the orchestrator, although a question is on screen. `gone`: for the orchestrator, because its
 * question isn't on screen any more. `aside`: for the orchestrator, because they want it so.
 */
export interface Told {
  what: "answer" | "beside" | "gone" | "aside";
  question: DenNeed | null;
  at: number;
}

/** What Enter does: the words go to somebody, or they stay. */
export type Sending =
  | { goes: true; to: Addressee; question: DenNeed | null }
  /** `isNews`: the person has to be told something; otherwise it was only the same hand again. */
  | { goes: false; isNews: boolean };

/** A draft outlives the world it was written in, and so does whom it is for. By engine. */
const drafts = new WeakMap<object, Draft>();

/**
 * How the field came to hold what it holds. `on`: somebody writes on. `anew`: all that was in it was
 * replaced. `undone`: undo or redo brought back what it held before.
 */
export type Change = "on" | "anew" | "undone";

/** How many drafts that were cleared or replaced are remembered, for undo. */
const PAST = 8;

export class DraftTarget {
  private draft: Draft | null = null;
  /** Drafts that were cleared, replaced or sent, the latest last. */
  private readonly past: Draft[] = [];
  private shown: DenNeed | null | undefined;
  private shownAt = Number.NEGATIVE_INFINITY;
  /** What was on screen before that, for long enough to be read: a question, or none. */
  private read: DenNeed | null = null;
  /** A question the person has set aside, to talk to the orchestrator instead. */
  private aside: string | null = null;
  /** The question which way to stop, while it is open. */
  private stop: DenNeed | null = null;
  /** The world itself has put that away, because they set it aside. */
  private isAway = false;

  constructor(
    private readonly engine: object,
    private readonly now: () => number = () => performance.now(),
  ) {}

  /** The question on screen, or none. Called whenever it may have changed. */
  look(question: DenNeed | null, stop: DenNeed | null = null, isAway = false): void {
    this.stop = stop;
    this.isAway = isAway;
    if (this.shown === undefined) this.read = question;
    else if (question?.id !== this.shown?.id) {
      if (this.isSettled) this.read = this.shown;
      this.shownAt = this.now();
    }
    this.shown = question;
  }

  /**
   * The field holds this now. Emptying it ends the draft, and what it was for; so does replacing
   * all of it. Undo brings the words back, and with them whom they were for.
   */
  typed(text: string, change: Change = "on"): void {
    if (!text.trim()) {
      this.end();
      return;
    }
    if (change === "undone") this.draft = this.before(text) ?? this.draft;
    else if (change === "anew" && !(this.draft && goesOn(this.draft.text, text))) {
      this.remember();
      this.draft = this.begin(text);
    }
    this.draft ??= this.kept(text) ?? this.begin(text);
    if (this.draft.text !== text) this.draft.trouble = null;
    this.draft.text = text;
    drafts.set(this.engine, this.draft);
  }

  /** The draft that held these words, or else the last one: undo never begins another. */
  private before(text: string): Draft | null {
    const was =
      this.past.findLast((d) => d.text === text) ?? (this.draft ? null : this.past.at(-1));
    if (!was) return null;
    this.remember();
    return { ...was, text, trouble: null };
  }

  private remember(): void {
    if (this.draft) this.past.push({ ...this.draft });
    if (this.past.length > PAST) this.past.shift();
  }

  private kept(text: string): Draft | null {
    const draft = drafts.get(this.engine);
    return draft?.text === text ? draft : null;
  }

  private begin(text: string): Draft {
    // Without a question on screen there is none to answer, however short a time ago it went.
    const seen = this.isSettled || !this.shown ? (this.shown ?? null) : this.read;
    const isAside = this.shown ? this.shown.id === this.aside : this.isAway;
    const question = this.shown ?? this.stop;
    const told: Told | null = isAside ? { what: "aside", question, at: LONG_AGO } : null;
    const stop = this.stop?.id ?? null;
    return { text, to: isAside ? null : seen, told, trouble: null, stop };
  }

  /** The question on screen that the words in the field, or typed next, are for. */
  get addressed(): DenNeed | null {
    const { draft, aside } = this;
    const question = this.shown ?? null;
    const id = draft ? draft.to?.id : question?.id;
    return question && question.id === id && question.id !== aside ? question : null;
  }
  /** Whom the draft is for; null is the orchestrator. */
  get to(): DenNeed | null {
    return this.draft?.to ?? null;
  }
  /** What the person was told about the draft, and why it came back, if it did. */
  get told(): Told | null {
    return this.draft?.told ?? null;
  }
  get trouble(): string | null {
    return this.draft?.trouble ?? null;
  }
  get isAside(): boolean {
    return this.aside !== null && this.aside === this.shown?.id;
  }

  /** What is typed goes to the orchestrator, although a question is open. */
  setAside(): void {
    const question = this.shown ?? null;
    this.aside = question?.id ?? null;
    if (!this.draft) return;
    this.draft.to = null;
    this.draft.told = { what: "aside", question, at: LONG_AGO };
  }

  /**
   * Whom a word that stops the factory is for; null when it isn't one. Such a word is never held
   * back, whatever else is on screen. A bare "now" or "finish" answers the question which way to
   * stop only when the draft was begun after that came up, and neither the question was set aside
   * nor the draft is for one that came later still.
   */
  stopping(text: string, messages: readonly DenMessage[]): Addressee | null {
    const { stop, draft } = this;
    if (stop) {
      const when = (id: string) => messages.findLastIndex((m) => m.need?.id === id);
      const isForLater = !!draft?.to && when(draft.to.id) > when(stop.id);
      const isPromised = !!draft?.told && !draft.to;
      const isAside = this.isAway || this.aside === stop.id;
      const isAnswer = draft?.stop === stop.id && !isForLater && !isPromised && !isAside;
      if (stopChoice(text, isAnswer)) return { need: stop.id };
    }
    return asksToStop(text) ? "orchestrator" : null;
  }

  /** Enter. The words go where the person knows they go; when that has changed, they stay once. */
  send(text: string): Sending {
    const question = this.shown ?? null;
    this.draft ??= this.begin(text);
    const { draft } = this;
    const { told, to } = draft;
    if (question?.takesAll) return this.go({ need: question.id }, question);
    // Too soon to have been read. This never begins again: only being told something new does.
    if (told && this.now() - told.at < SETTLE_MS) return { goes: false, isNews: false };
    if (to && to.id === question?.id) return this.go({ need: to.id }, question);
    if (!to && (told || !question)) return this.go("orchestrator", null);
    // Told twice, it is for the orchestrator, so no row of questions can hold words back for ever.
    const isAnswer = question?.freeText === true && question.id !== this.aside && !told;
    draft.to = isAnswer ? question : null;
    const what = isAnswer ? "answer" : question ? "beside" : "gone";
    draft.told = { what, question, at: this.now() };
    return { goes: false, isNews: true };
  }

  private go(to: Addressee, question: DenNeed | null): Sending {
    this.end();
    return { goes: true, to, question };
  }

  /**
   * It is in the field again, because it didn't get through or had made room for something else,
   * and still for whom it was. `told`: what had been said about that, if it is known.
   */
  returned(text: string, to: DenNeed | null, trouble: string | null, told?: Told | null): void {
    // Whoever was told that it didn't reach the orchestrator knows whom it is for.
    const question = trouble ? null : (this.shown ?? null);
    const known: Told | null = to ? null : { what: "aside", question, at: LONG_AGO };
    this.draft = { text, to, told: told === undefined ? known : told, trouble, stop: null };
    drafts.set(this.engine, this.draft);
  }

  /** The server is back: the reason why it didn't get through, if that was it, is over. */
  back(): void {
    if (this.draft?.trouble) this.draft.trouble = onceBack(this.draft.trouble);
  }

  /** The words are gone: the next ones may answer the question again, unless that is how to stop. */
  end(): void {
    this.remember();
    this.draft = null;
    if (this.aside !== this.stop?.id) this.aside = null;
    drafts.delete(this.engine);
  }

  /** Whether what is on screen has been there long enough to have been read. */
  private get isSettled(): boolean {
    return this.now() - this.shownAt >= SETTLE_MS;
  }
}

const LONG_AGO = Number.NEGATIVE_INFINITY;

/**
 * Whether the words that replaced a whole draft are still the same one: dictation, for one, writes
 * all of the field again with every word it hears. A word that stops the factory never is.
 */
function goesOn(before: string, after: string): boolean {
  if (stopChoice(after, true)) return false;
  const [was, is] = [before.trim().toLowerCase(), after.trim().toLowerCase()];
  return is.startsWith(was) || (was.length >= SAME && is.startsWith(was.slice(0, SAME)));
}
/** As many first letters in common make it the same draft. */
const SAME = 4;
