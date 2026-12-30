import { onPageHidden, pageHidden } from "@/lib/page-hidden";
import { bare, type Token } from "../grammar/tokens";
import type { Body } from "./body";
import { commonRun } from "./letters";
import { type Busy, type FrameContext, type Placed, Word } from "./word";

/**
 * The press: holds every word on the page and turns one setting of the page into the next. Words
 * that stay glide to their new place, words that go lose their weight, words that come are said.
 */
export interface SetOptions {
  /** Ms before anything happens. */
  start?: number;
  /** Ms from one new word to the next. */
  pace?: number;
  /** How hard new words are said, 0..1. */
  crest?: number;
  /** You are typing: at once, one letter at a time. */
  quick?: boolean;
  /** Words whose weight goes into another word (its key) instead of just going. */
  absorb?: { test: (token: Token) => boolean; into: string };
}

/** Little words that only stay when a neighbour stays too: a lone "the" crossing a page means nothing. */
const LITTLE = new Set(
  "a an the to of in on at for and is are has as or it with one be being have been by i i'll that".split(
    " ",
  ),
);
/** Effort is forgotten after this long: a tool call can't be seen any more. */
const REMEMBERED_MS = 7000;
/** When what is absorbed has arrived, and the word that takes it begins to swell. */
const LANDING_MS = 620;

export class Press {
  private words: Word[] = [];
  private leaving: Word[] = [];
  private bodies: Body[] = [];
  private readonly strikes = new Map<string, { at: number; amount: number }[]>();
  /** When the last word is said that has been set so far. */
  private lastSaid = 0;
  private raf = 0;
  private timer: ReturnType<typeof setTimeout> | undefined;
  private isGone = false;
  still = false;

  private readonly offHidden = onPageHidden(() => this.wake());

  constructor(private readonly layer: HTMLElement) {}

  add(body: Body): void {
    this.bodies.push(body);
  }

  /** Sets the page; says in how many ms everything on it has been said and is in place. */
  set(next: Placed[], options: SetOptions = {}): number {
    const { still } = this;
    const { start = 0, crest = 0.75, quick = false, absorb } = options;
    const duration = quick ? 300 : 820;
    const pace = still ? 0 : (options.pace ?? 58);
    const now = performance.now() + start;
    const pairs = this.match(next);
    const staying = new Set(pairs.values());
    const going = this.words.filter((word) => !staying.has(word));
    const moveAt = quick || !going.length ? now : now + 130;
    let at = quick ? now : now + (going.length ? 330 : 60) + (pairs.size ? 120 : 0);
    if (!quick && !still) {
      // New words wait until the ones that stay are out of their way, and never overtake each other.
      const isFar = [...pairs].some(([i, word]) => {
        const to = next[i];
        return to && word.size && Math.abs(word.x - to.x) + Math.abs(word.y - to.y) > to.size * 0.6;
      });
      if (isFar) at = Math.max(at, moveAt + duration * 0.66);
      if (absorb) at = Math.max(at, now + LANDING_MS + 260);
      at = Math.max(at, this.lastSaid + pace);
    }

    let wave = 0;
    let previous = "";
    let into: { x: number; y: number } | null = null;
    this.words = next.map((placed, i) => {
      let word = pairs.get(i);
      if (still && word && isElsewhere(word, placed)) {
        // Without motion a word doesn't travel: it fades here and is there.
        going.push(word);
        word = undefined;
      }
      const isNew = !word;
      word ??= new Word(this.layer);
      const { token } = placed;
      const phrase = token.live?.join() ?? "";
      if (phrase !== previous) wave = 0;
      word.wave = wave;
      wave += token.text.length;
      previous = phrase;
      const takesWeight = absorb?.into === placed.key;
      if (takesWeight) into = { x: placed.x + placed.width / 2, y: placed.y - placed.size * 0.2 };
      // A word that turns into another does so where it stands, without waiting its turn; the one
      // that takes the weight is there before the rest of its sentence.
      const isOwnTime = !quick && (!isNew || takesWeight);
      const ownTime = takesWeight ? now + LANDING_MS : moveAt + duration * 0.22;
      const arrival = {
        at: isOwnTime ? ownTime : at,
        moveAt: moveAt + Math.min(260, i * 7),
        duration,
        crest: still ? 0 : crest,
        step: still || quick ? 0 : 9,
      };
      word.become(placed, now, arrival, still);
      if (isNew && !isOwnTime) {
        this.lastSaid = at;
        if (!quick && !still)
          at += pace + token.text.length * 4 + (/[,.?]$/.test(token.text) ? pace * 1.3 : 0);
      }
      return word;
    });

    let pulled = 0;
    for (const word of going) {
      const isPulled = into !== null && !still && absorb?.test(word.token);
      word.leave(
        performance.now() + (isPulled ? 60 + pulled++ * 34 : start),
        isPulled ? into : null,
      );
    }
    this.leaving.push(...going);
    this.wake();
    return Math.max(at, moveAt + duration) - performance.now();
  }

  /** A tool call of an agent, or something else that gives weight, 0..1. */
  strike(id: string, weight: number, delay = 0): void {
    const at = performance.now() + delay;
    const recent = (this.strikes.get(id) ?? []).filter((strike) => at - strike.at < REMEMBERED_MS);
    recent.push({ at, amount: 0.24 + weight * 0.9 });
    this.strikes.set(id, recent);
    let isSeen = false;
    for (const word of this.words) {
      if (!word.live?.includes(id)) continue;
      word.isAwake = isSeen = true;
    }
    if (isSeen && !this.still) this.wake();
  }
  forget(id: string): void {
    this.strikes.delete(id);
  }

  setStill(still: boolean): void {
    this.still = still;
    for (const word of this.words) word.isAwake = true;
    this.wake();
  }
  setHot(phrase: string, on: boolean): void {
    for (const word of this.words) word.setHot(on && word.token.phrase === phrase);
    this.wake();
  }
  setTone(phrase: string, tone: "done" | "failed" | undefined): void {
    for (const word of this.words)
      if (word.token.phrase === phrase && (tone || word.token.heavy)) word.setTone(tone);
  }
  /** Everything on the page gives up its weight at once. */
  drain(duration: number): void {
    const now = performance.now();
    for (const word of this.words) word.drain(now, this.still ? 1 : duration);
    this.wake();
  }
  /** The words of a phrase lose their footing, each a little differently and always the same way. */
  fall(phrase: string): void {
    if (this.still) return;
    const now = performance.now();
    this.words
      .filter((word) => word.token.phrase === phrase)
      .forEach((word, i) => {
        const lean = Math.sin(i * 2.7 + 1);
        word.fall(now + i * 45, 0.1 + 0.09 * Math.abs(lean), lean * 2.6);
      });
    this.wake();
  }
  /** Some words go, one after the other, and nothing closes the gap yet. Says how many. */
  lose(test: (token: Token) => boolean, between: number): number {
    const now = performance.now();
    const going = this.words.filter((word) => test(word.token));
    going.forEach((word, i) => {
      word.leave(now + i * between);
    });
    this.leaving.push(...going);
    this.words = this.words.filter((word) => !going.includes(word));
    this.wake();
    return going.length;
  }

  wake(): void {
    // What would have moved meanwhile is simply in its place when somebody looks again.
    if (this.raf || this.isGone || pageHidden()) return;
    clearTimeout(this.timer);
    this.raf = requestAnimationFrame(this.frame);
  }
  destroy(): void {
    this.isGone = true;
    this.offHidden();
    cancelAnimationFrame(this.raf);
    clearTimeout(this.timer);
    this.words = [];
    this.leaving = [];
    this.bodies = [];
    this.strikes.clear();
  }

  private readonly frame = () => {
    this.raf = 0;
    if (this.isGone || pageHidden()) return;
    const now = performance.now();
    const context: FrameContext = { now, still: this.still, effort: this.effort };
    let busy = 0 as Busy;
    const raise = (one: Busy) => {
      if (one > busy) busy = one;
    };
    for (const word of this.words) if (word.isAwake) raise(word.frame(context));
    for (const word of this.leaving) raise(word.frame(context));
    if (this.leaving.length) this.leaving = this.leaving.filter((word) => !word.isOver);
    for (const body of this.bodies) if (body.frame(now)) raise(2);
    // Movement is drawn at full rate, a change of weight at about thirty frames, rest not at all.
    if (busy === 2) this.raf = requestAnimationFrame(this.frame);
    else if (busy === 1) this.timer = setTimeout(() => this.wake(), 28);
  };

  /** The sum of recent tool calls: a quick rise, then a slow settling. */
  private readonly effort = (ids: string[], at: number): number => {
    let sum = 0;
    for (const id of ids)
      for (const strike of this.strikes.get(id) ?? []) {
        const seconds = (at - strike.at) / 1000;
        if (seconds > 0)
          sum += strike.amount * (1 - Math.exp(-seconds / 0.09)) * Math.exp(-seconds / 0.95);
      }
    return 1 - Math.exp(-1.5 * sum);
  };

  /** Which words of the page now are which words of the next one: next index → word. */
  private match(next: Placed[]): Map<number, Word> {
    const pairs = new Map<number, Word>();
    const used = new Set<Word>();
    const take = (i: number, word: Word | undefined) => {
      if (!word || used.has(word) || pairs.has(i)) return;
      pairs.set(i, word);
      used.add(word);
    };
    const byKey = new Map(this.words.map((word) => [word.key, word]));
    next.forEach(({ key, token }, i) => {
      const word = byKey.get(key);
      if (word && (token.slot || bare(word.token.text) === bare(token.text))) take(i, word);
    });
    next.forEach(({ token }, i) => {
      if (token.from)
        take(
          i,
          this.words.find((word) => !used.has(word) && bare(word.token.text) === token.from),
        );
    });

    const free = this.words.filter((word) => !used.has(word));
    const open = next.map((_, i) => i).filter((i) => !pairs.has(i));
    const isSame = (word: Word, i: number) => {
      const token = next[i]?.token;
      if (!token || !!word.token.raised !== !!token.raised) return false;
      return bare(word.token.text) === bare(token.text);
    };
    const run = commonRun(free, open, isSame);
    run.forEach(([a, b], n) => {
      const word = free[a];
      const i = open[b];
      if (!word || i === undefined) return;
      const hasNeighbour = [run[n - 1], run[n + 1]].some(
        (other) => other && Math.abs(other[0] - a) === 1 && Math.abs(other[1] - b) === 1,
      );
      if (hasNeighbour || !LITTLE.has(bare(word.token.text))) take(i, word);
    });
    // What moved out of order (your words, from the end of a page to its start) still stays itself.
    for (const i of open) {
      const text = bare(next[i]?.token.text ?? "");
      if (pairs.has(i) || text.length < 3 || LITTLE.has(text)) continue;
      take(
        i,
        free.find((word) => !used.has(word) && isSame(word, i)),
      );
    }
    return pairs;
  }
}

const isElsewhere = (word: Word, to: Placed) =>
  Math.abs(word.x - to.x) > 1 || Math.abs(word.y - to.y) > 1 || Math.abs(word.size - to.size) > 0.5;
