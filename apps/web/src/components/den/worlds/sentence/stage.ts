import { answersKey, SETTLE_MS } from "../../model/answer-guard";
import type { DenNeed, DenOption } from "../../model/engine";
import { guardPresses, type PressGuard } from "../../talk/guard-presses";
import { type Token, textOf } from "./grammar/tokens";
import { type Frame, frameOf, Marks } from "./marks";
import { byPhrase, Overlay, type Pressable } from "./overlay";
import type { Page } from "./pages";
import type { Parts } from "./parts";
import { ReadingArea } from "./reading-area";
import { layOut, MINE, type Setting, shapeOf } from "./type/layout";
import { clamp, restWeight } from "./type/metrics";
import { Press, type SetOptions } from "./type/press";
import type { Placed } from "./type/word";

/**
 * Lays a page out and hands it to the press, then puts everything that isn't a word in its place:
 * the full stop and the caret, the rules and the buttons, and what is read at a reading size.
 */
export interface StageEvents {
  press(phrase: string): void;
  choose(need: DenNeed, option: DenOption): Promise<void>;
  /** What is not type: a long reply, or the conversation. */
  show(page: Page): void;
  lostFocus(): void;
}

export class Stage {
  readonly press: Press;
  page: Page | null = null;
  private readonly marks: Marks;
  private readonly overlay: Overlay;
  private readonly reading: ReadingArea;
  private main: Setting | null = null;
  /** The setting of the last page that had a text, so the next one keeps its size and breaks. */
  private before: Setting | null = null;
  private placed: Placed[] = [];
  /** Answers that are words of the page take no press before they can have been read. */
  private readonly presses: PressGuard;
  private askedKey = "";
  private readonly timers = new Set<ReturnType<typeof setTimeout>>();

  constructor(
    private readonly parts: Parts,
    private readonly events: StageEvents,
    still: boolean,
  ) {
    this.press = new Press(parts.words);
    this.press.still = still;
    this.marks = new Marks(parts, this.press);
    this.reading = new ReadingArea(parts, events.choose);
    this.presses = guardPresses(parts.hits, {
      isAnswer: (button) => button.dataset.phrase?.startsWith("o:") ?? false,
    });
    this.overlay = new Overlay(parts.rules, parts.hits, {
      press: events.press,
      hot: (phrase, isHot) => this.press.setHot(phrase, isHot),
      lostFocus: events.lostFocus,
    });
  }

  /** Whether the whole of what a need would approve has been on screen. */
  hasRead(need: DenNeed): boolean {
    return this.reading.hasRead(need);
  }

  /** The question a person sees: the page itself, or named above their draft. */
  get asked(): DenNeed | null {
    const { page } = this;
    return (page?.kind === "ask" ? page.need : page?.beside) ?? null;
  }

  /** What the space bar scrolls. */
  get scrolling(): HTMLElement | null {
    return this.reading.scrolling;
  }

  /** Shows a page; says in how many ms it has been said and is in place. */
  show(page: Page, how: SetOptions = {}): number {
    const isFirst = this.page === null;
    const isSameKind = this.page?.kind === page.kind;
    this.page = page;
    this.parts.root.dataset.page = page.kind;
    const text = textOf(page.main);
    this.parts.spoken.textContent = /\p{L}$/u.test(text) ? `${text}.` : text;
    this.events.show(page);

    const frame = frameOf(this.parts.root);
    const width = frame.width - frame.margin * 2;
    const words: Placed[] = [];
    let y = frame.top;
    let edge: Setting | null = null;
    if (page.edge?.length) {
      const box = { x: frame.margin, y, width: Math.min(width, 860), height: frame.height / 3 };
      const size = frame.edgeSize;
      edge = layOut(page.edge, box, { max: size, min: size, tail: 2.6, leading: 1.32 });
      words.push(...this.place(page.edge, edge, true));
      y = edge.bottom + (frame.isPhone ? 26 : 40);
    }

    const room = frame.height - y - frame.footRoom;
    const needed = this.reading.fill(page, room);
    this.main = null;
    if (page.main.length) {
      const height = Math.max(60, room - needed);
      const before = isSameKind && !page.isNew ? this.before : null;
      this.main = layOut(
        page.main,
        { x: frame.margin, y, width, height },
        {
          max: Math.min(largest(page, frame), height),
          tail: page.tail ?? 0.42,
          size: before?.size,
          lineEnds: before?.lineEnds,
          flow: page.flow,
          expected: page.expected,
        },
      );
      this.before = this.main;
      words.push(...this.place(page.main, this.main, false));
    }
    this.reading.place(page, frame, this.main?.bottom ?? y);
    // Where the conversation and a draft too long for the page begin: below the line at the edge.
    this.parts.root.style.setProperty("--sentence-top", `${Math.round(y)}px`);

    const settled = this.press.set(words, how);
    const isQuick = how.quick ?? false;
    this.placed = words;
    this.marks.placeStop(page, frame, this.main, edge, isQuick);
    if (isFirst) this.marks.landStop(settled - 420);
    this.marks.placeCaret(page, frame, this.main, settled, isQuick);
    this.overlay.drawRules(words, settled, this.press.still);
    this.overlay.drawHits(this.pressables(page));
    const asked = page.kind === "ask" && page.need ? answersKey(page.need) : "";
    // Which way to stop was asked for just now, and stopping never waits.
    if (page.need?.kind === "stop") this.presses.open();
    else if (asked && asked !== this.askedKey)
      this.presses.arrive(Math.max(0, settled - SETTLE_MS));
    this.askedKey = asked;
    this.press.wake();
    return settled;
  }

  /** The same page in a room of another size, or with a font that has just arrived. */
  layAgain(): void {
    if (!this.page) return;
    this.before = null;
    this.show(this.page, { quick: true });
  }

  /** Every word gives up its weight at once, and the full stop takes it. */
  drain(duration: number): void {
    this.press.drain(duration);
    this.marks.takeWeight(duration);
    this.press.wake();
  }

  /** Some words go; the gap stays a moment; then the line closes over it. */
  lose(test: (token: Token) => boolean, done: () => void): void {
    const between = 300;
    const count = this.press.lose(test, between);
    if (!count) {
      done();
      return;
    }
    const { page, main } = this;
    const gone = 420 + count * between;
    this.marks.hideCaret(gone - 260);
    this.after(gone + 560, () => {
      if (!page || !main || this.page !== page) return;
      const left = page.main
        .map((token, i) => ({ token, line: main.places[i]?.line ?? 0 }))
        .filter(({ token }) => !test(token));
      const kept = left.map(({ token, line }, i) => ({
        ...token,
        newline: i > 0 && line !== left[i - 1]?.line,
      }));
      this.show({ ...page, main: kept, flow: "kept", caret: null });
    });
    this.after(gone + 2260, done);
  }

  /** The letter of the draft under a point. */
  offsetAt(x: number, y: number): number | null {
    const { page, main } = this;
    if (!page || !main) return null;
    let nearest: number | null = null;
    let distance = Number.POSITIVE_INFINITY;
    page.main.forEach((token, i) => {
      const at = main.places[i];
      if (!at || token.offset === undefined) return;
      const { centres, width } = shapeOf(token, main.size);
      const edges = [
        0,
        ...centres.slice(1).map((centre, n) => ((centres[n] ?? 0) + centre) / 2),
        width,
      ];
      for (const [n, edge] of edges.entries()) {
        const away =
          Math.abs(at.y - main.size * 0.33 - y) * 4 + Math.abs(at.x + edge * main.size - x);
        if (away >= distance) continue;
        distance = away;
        nearest = token.offset + n;
      }
    });
    return nearest;
  }

  destroy(): void {
    for (const timer of this.timers) clearTimeout(timer);
    this.marks.destroy();
    this.overlay.destroy();
    this.press.destroy();
  }

  private after(ms: number, run: () => void): void {
    const timer = setTimeout(() => {
      this.timers.delete(timer);
      run();
    }, ms);
    this.timers.add(timer);
  }

  private place(tokens: Token[], setting: Setting, isEdge: boolean): Placed[] {
    const { still } = this.press;
    return tokens.flatMap((token, i) => {
      const at = setting.places[i];
      if (!at) return [];
      const isPlain = isEdge && !token.tone && !token.live;
      const shown: Token = isPlain ? { ...token, tone: "soft" } : token;
      return [
        { ...at, key: token.key, token: shown, isEdge, rest: weightOf(token, at.size, still) },
      ];
    });
  }

  private pressables(page: Page): Pressable[] {
    const { pressable } = page;
    if (!pressable) return [];
    return [...byPhrase(this.placed)].flatMap(([phrase, placed]) => {
      const label = pressable(phrase);
      if (!label) return [];
      const said = textOf(placed.map(({ token }) => token)).replace(/[,.]$/, "");
      const unfolds = /^(g:|(mine|scout|resting|stopped)$)/.test(phrase);
      return [
        {
          phrase,
          placed,
          label: label === true ? said : label,
          isOpen: unfolds ? page.openedId === phrase : undefined,
        },
      ];
    });
  }
}

function largest(page: Page, { isPhone, width, height }: Frame): number {
  if (isPhone) return Math.min(page.max, page.kind === "draft" ? 66 : 82);
  // A page whose lines are kept has its size already.
  if (page.flow === "kept") return 1000;
  return page.max * clamp(Math.min(height / 900, width / 1440), 0.7, 1.6);
}

/** The weight a word rests at. */
function weightOf(token: Token, size: number, still: boolean): number {
  if (token.raised) return restWeight(size) - 40;
  if (token.hair && size > 60) return 100;
  if (token.heavy) return 820;
  let weight = restWeight(size);
  // Without motion the words of work are simply heavier, as they are on average.
  if (token.live) weight += still ? 210 : 75;
  else if (token.mine) weight += MINE;
  if (token.thin) weight -= 70;
  if (token.strong) weight += 130;
  return Math.max(100, weight);
}
