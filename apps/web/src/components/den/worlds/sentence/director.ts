import { onPageHidden, pageHidden } from "@/lib/page-hidden";
import type { DenEngine } from "../../model/engine";
import { linkTarget } from "../../model/links";
import { Composer } from "./compose";
import { textOf } from "./grammar/tokens";
import type { Opened } from "./grammar/view";
import { Moments } from "./moments";
import { isLoading, openNeeds } from "./needs";
import type { Stage } from "./stage";
import { Talk } from "./talk";
import type { SetOptions } from "./type/press";

/**
 * Decides when the page turns. The factory may change ten times a minute; its sentence is
 * rewritten at a pace someone can read, and always from the state as it is at that moment, so what
 * changed in between is simply part of the next one. You, a question and a stop never wait.
 */
export interface DirectorOptions {
  engine: DenEngine;
  stage: Stage;
  isStill(): boolean;
  /** Someone's pointer or focus is on the sentence, so it doesn't fold back by itself. */
  isTouched(): boolean;
}
export interface Draft {
  text: string;
  caret: number;
  selection: [from: number, to: number] | null;
  /** The question it is for, if it is for one. */
  to: string | null;
}

/** The factory's sentence rests at least this long before it changes again. */
const REST_MS = 3000;
/** What was said longer ago than this is no news when the page opens. */
const NEWS_MS = 60_000;
const JUST_NOW_MS = 6000;

export class Director {
  readonly engine: DenEngine;
  readonly stage: Stage;
  readonly talk: Talk;
  readonly moments: Moments;
  readonly composer: Composer;
  draft: Draft | null = null;
  isPast = false;
  opened: Opened | null = null;
  /** Questions a person has put aside for now; they stay in the sentence. */
  readonly aside = new Set<string>();
  /** Questions that a person has asked to see now, although the conversation doesn't ask them. */
  readonly recalled = new Set<string>();
  /** The question that waited, but wasn't on the page, when the draft was begun: it isn't for that. */
  passed: string | null = null;
  /** How the next page is said, when it isn't said the usual way. */
  how: SetOptions | null = null;
  private signature = "";
  private freeAt = 0;
  private wasOffline = false;
  private isStarted = false;
  private readonly timers = new Map<string, ReturnType<typeof setTimeout>>();
  private readonly offs: (() => void)[] = [];

  constructor(private readonly options: DirectorOptions) {
    this.engine = options.engine;
    this.stage = options.stage;
    this.talk = new Talk(this);
    this.moments = new Moments(this);
    this.composer = new Composer(this);
  }
  get isStill(): boolean {
    return this.options.isStill();
  }
  /** Nobody can read what was said: the page is hidden, or a draft is on it. */
  get isCovered(): boolean {
    return pageHidden() || this.draft !== null;
  }

  /** The first sentence, said a little slower than the ones after it. */
  start(isAnotherWorld = false): void {
    this.isStarted = true;
    this.listen();
    this.wasOffline = this.engine.state.offline;
    this.how = { pace: 70, crest: 1, start: 160 };
    this.openWithNews(isAnotherWorld);
    // In another world they have just been looking at it.
    if (!this.talk.isOn && (!isAnotherWorld || this.engine.state.speaking)) this.talk.restore();
    this.turn(true);
  }
  /**
   * What CodeDen itself has just said comes first where the factory's sentence knows nothing of it:
   * that something waits in the full app, or why this world is here instead of another.
   */
  private openWithNews(isAnotherWorld: boolean): void {
    const { state } = this.engine;
    const last = state.messages.at(-1);
    if (last?.from !== "den" || last.need || last.streaming) return;
    const leadsAway = last.links?.some(({ href }) => linkTarget(href)?.kind === "app");
    const isWhy = isAnotherWorld && last.markdown === undefined;
    const age = this.engine.now() - last.at;
    if (age < (leadsAway ? NEWS_MS : isWhy ? JUST_NOW_MS : 0)) this.talk.denSaid(last);
  }
  destroy(): void {
    for (const off of this.offs) off();
    for (const timer of this.timers.values()) clearTimeout(timer);
    this.timers.clear();
    this.isStarted = false;
  }

  // ---- turning the page --------------------------------------------------------------------------

  /** Says what is true now, unless the page is still being read. `isForced`: it can't wait. */
  turn(isForced = false): void {
    if (!this.isStarted) return;
    this.cancel("turn");
    if (this.moments.holds(isForced)) return;
    const { stage, composer } = this;
    const page = composer.page();
    const signature = composer.sign(page);
    if (signature === this.signature) return;
    const wait = this.freeAt - performance.now();
    if (wait > 0 && !isForced && page.kind === "sentence" && stage.page?.kind === "sentence") {
      this.after("turn", wait + 10, () => this.turn());
      return;
    }
    this.signature = signature;
    const how: SetOptions = { ...this.how };
    this.how = null;
    if (page.kind === "draft") Object.assign(how, { quick: true, crest: 0.5 });
    if (page.kind === "talk") Object.assign(how, { pace: 34, crest: 0.55 });
    const settled = stage.show(page, how);
    if (page.kind === "sentence") this.rest(Math.max(0, settled) + REST_MS);
  }
  /** Leaves what is on the page alone for a while. */
  rest(ms: number): void {
    this.freeAt = performance.now() + ms;
  }
  /** The next turn draws even when the words are the same. */
  forgetPage(): void {
    this.signature = "";
  }

  /** One timer for each name; setting it again starts it over. */
  after(name: string, ms: number, run: () => void): void {
    this.cancel(name);
    const timer = setTimeout(() => {
      this.timers.delete(name);
      run();
    }, ms);
    this.timers.set(name, timer);
  }
  cancel(name: string): void {
    clearTimeout(this.timers.get(name));
    this.timers.delete(name);
  }
  isAfter(name: string): boolean {
    return this.timers.has(name);
  }

  // ---- what a person does ---------------------------------------------------------------------------

  write(draft: Draft): void {
    const hadDraft = this.draft !== null;
    this.draft = draft.text ? draft : null;
    if (this.draft && !hadDraft) {
      const { page } = this.stage;
      const id = this.composer.asking?.id ?? null;
      const isOnPage = !page || (page.kind === "ask" && page.need?.id === id);
      this.passed = isOnPage || draft.to === id ? null : id;
      this.isPast = false;
      this.opened = null;
      this.moments.end();
    }
    // Given up, it uncovers what was said before it.
    if (hadDraft && !this.draft) this.talk.goOn();
    if (this.draft || hadDraft) this.turn(true);
  }
  open(opened: Opened | null): void {
    this.opened = opened;
    this.how = { pace: 26 };
    this.turn(true);
    this.cancel("fold");
    if (!opened) return;
    const fold = () => {
      if (this.options.isTouched()) this.after("fold", 4000, fold);
      else if (this.opened) this.open(null);
    };
    const words = textOf(this.stage.page?.main ?? []).split(" ").length;
    this.after("fold", 5000 + words * 260, fold);
  }
  showPast(isPast: boolean): void {
    if (this.isPast === isPast) return;
    this.isPast = isPast;
    this.opened = null;
    this.turn(true);
  }
  /** One step back: what is unfolded folds, a reply is done with, a question waits aside. */
  back(): void {
    const { asking } = this.composer;
    if (this.opened) this.open(null);
    else if (this.isPast) this.showPast(false);
    else if (this.talk.isOn) this.talk.leave();
    else if (asking) {
      this.aside.add(asking.id);
      this.turn(true);
    }
  }
  /** Whether the question which way to stop is open, but put aside. */
  get isStopAside(): boolean {
    return openNeeds(this.engine.state).some(
      ({ kind, id }) => kind === "stop" && this.aside.has(id),
    );
  }
  /** Takes up the questions that were put aside. */
  takeUp(): void {
    this.aside.clear();
    this.talk.clear();
    const next = openNeeds(this.engine.state).find((need) => !isLoading(need));
    if (next && !this.composer.asking) {
      this.recalled.add(next.id);
      this.engine.recall(next.id);
    }
    this.turn(true);
  }

  // ---- what the engine says ---------------------------------------------------------------------------

  private listen(): void {
    const { engine, stage, moments, talk } = this;
    const turn = () => this.turn();
    const turnNow = () => this.turn(true);
    this.offs.push(
      engine.on("message", ({ message }) =>
        message.from === "you" ? talk.youSaid(message) : talk.denSaid(message),
      ),
      engine.on("delta", ({ message }) => {
        if (talk.den === message) turnNow();
      }),
      engine.on("said", ({ message }) => {
        if (!moments.hears(message)) talk.complete(message);
      }),
      engine.on("answered", ({ message }) => {
        this.recalled.delete(message.need?.id ?? "");
        turnNow();
      }),
      engine.on("activity", ({ work, weight }) => stage.press.strike(work.id, weight)),
      engine.on("needs", () => {
        moments.end();
        this.opened = null;
        turnNow();
      }),
      engine.on("settled", turnNow),
      engine.on("failed", ({ work }) => moments.fail(work)),
      engine.on("shipped", ({ work }) => {
        stage.press.forget(work.id);
        moments.ship(work);
      }),
      engine.on("dropped", ({ work }) => {
        stage.press.forget(work.id);
        turn();
      }),
      engine.on("filed", turn),
      engine.on("step", turn),
      engine.on("scout", turn),
      engine.on("found", ({ project, count }) => moments.find(project, count)),
      engine.on("draining", turnNow),
      engine.on("stopped", () => moments.halt()),
      engine.on("resumed", () => {
        moments.lastWord = null;
        turnNow();
      }),
      engine.on("factory", () => moments.change()),
      engine.on("reset", () => this.reset()),
      // Whatever changes without an event of its own is in the next sentence.
      engine.subscribe(() => {
        const { offline } = engine.state;
        const hasTurned = offline !== this.wasOffline;
        this.wasOffline = offline;
        if (hasTurned) turnNow();
        else if (!this.isAfter("turn")) this.after("turn", 1000, turn);
      }),
      // What came while nobody saw the page has its time from now on.
      onPageHidden(() => {
        if (!pageHidden()) talk.goOn();
      }),
    );
  }
  private reset(): void {
    for (const timer of this.timers.values()) clearTimeout(timer);
    this.timers.clear();
    this.moments.clear();
    // What was put aside stays there for as long as it waits.
    const open = new Set(openNeeds(this.engine.state).map(({ id }) => id));
    for (const ids of [this.recalled, this.aside])
      for (const id of ids) if (!open.has(id)) ids.delete(id);
    this.opened = null;
    this.how = null;
    this.freeAt = 0;
    this.forgetPage();
    this.talk.restore();
    this.turn(true);
  }
}
