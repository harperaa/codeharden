import type { Token } from "./grammar/tokens";
import type { Page } from "./pages";
import type { Parts } from "./parts";
import { Body } from "./type/body";
import { type Setting, shapeOf } from "./type/layout";
import { clamp, wordSpace } from "./type/metrics";
import type { Press } from "./type/press";

/** The room a page is laid out in, in px. */
export interface Frame {
  width: number;
  height: number;
  isPhone: boolean;
  margin: number;
  top: number;
  /** The baseline of whoever waits outside the text, and the room kept free for it. */
  foot: number;
  footRoom: number;
  edgeSize: number;
}
export function frameOf(root: HTMLElement): Frame {
  const { clientWidth: width, clientHeight } = root;
  // An on-screen keyboard covers the foot of the page on some phones without resizing it.
  const height = Math.min(clientHeight, window.visualViewport?.height ?? Number.POSITIVE_INFINITY);
  const isPhone = width < 620;
  return {
    width,
    height,
    isPhone,
    margin: isPhone ? 22 : clamp(width * 0.052, 40, 118),
    top: isPhone ? 30 : clamp(height * 0.062, 40, 76),
    foot: height - 46,
    footRoom: isPhone ? 84 : 92,
    edgeSize: isPhone ? 17 : width < 1100 ? 20 : 22,
  };
}

/** The caret at the foot of the page, and the full stop when it waits there. */
const FOOT_CARET = 30;
const FOOT_STOP = 72;
/** The full stop's side and the space before it, in em, and its least and largest side in px. */
const STOP = { side: 0.155, gap: 0.045, least: 9, most: 46 };
const sideOf = (size: number) => Math.min(STOP.most, Math.max(STOP.least, size * STOP.side));
/** What the full stop grows by when it takes the weight of every word. */
export const STOPPED_MASS = 1.95;

/**
 * The two marks on the page that aren't words: the full stop, which is always there and always the
 * switch, and the caret, which is where you are.
 */
export class Marks {
  private readonly stop: Body;
  private readonly caret: Body;
  private readonly timers = new Map<"stop" | "caret", ReturnType<typeof setTimeout>>();

  constructor(
    private readonly parts: Parts,
    private readonly press: Press,
  ) {
    this.stop = new Body(({ x, y, size, mass }) => {
      const side = sideOf(size) * mass;
      const { style } = parts.stop;
      style.transform = `translate(${(x + side / 2).toFixed(2)}px,${(y - side / 2).toFixed(2)}px)`;
      style.setProperty("--side", `${side.toFixed(2)}px`);
      // Its name stands clear below the caret and the lines under choices.
      style.setProperty("--drop", `${(size * 0.2 + 8).toFixed(1)}px`);
    });
    this.caret = new Body(({ x, y, size }) => {
      const wide = Math.max(2.5, size * 0.042) / 10;
      const high = (size * 0.98) / 100;
      parts.caret.style.transform = `translate(${x.toFixed(2)}px,${(y - size * 0.8).toFixed(2)}px) scale(${wide.toFixed(4)},${high.toFixed(4)})`;
    });
    press.add(this.stop);
    press.add(this.caret);
  }

  placeStop(
    page: Page,
    frame: Frame,
    main: Setting | null,
    edge: Setting | null,
    isQuick: boolean,
  ): void {
    const at = { main, edge, foot: null }[page.stopAt];
    this.parts.stop.dataset.at = at ? page.stopAt : "foot";
    const { still } = this.press;
    const travel = { delay: still ? 0 : 150, duration: isQuick ? 300 : 860, cut: still };
    const mass = page.mass ?? 1;
    if (!at) {
      this.stop.go({ x: frame.margin, y: frame.foot, size: FOOT_STOP, mass }, travel);
      return;
    }
    const isMain = page.stopAt === "main";
    const last = (isMain ? page.main : page.edge)?.at(-1);
    const after =
      isMain && isQuestion(last) ? dotOf(last, at.size) : at.size * (isMain ? STOP.gap : 0.3);
    this.stop.go({ x: at.end.x + after, y: at.end.y, size: at.size, mass }, travel);
  }
  /** The first sentence is said before its full stop lands. */
  landStop(after: number): void {
    this.parts.stop.style.opacity = "0";
    this.after("stop", Math.max(0, after), () => {
      this.parts.stop.style.opacity = "";
    });
  }
  takeWeight(duration: number): void {
    const { x, y, size } = this.stop.at;
    this.stop.go({ x, y, size, mass: STOPPED_MASS }, { duration, cut: this.press.still });
  }

  /** After the last word, in your own, or outside at the foot. `settled`: when all is said, in ms. */
  placeCaret(
    page: Page,
    frame: Frame,
    main: Setting | null,
    settled: number,
    isQuick: boolean,
  ): void {
    const { classList } = this.parts.caret;
    clearTimeout(this.timers.get("caret"));
    if (!page.caret) {
      classList.add("is-off");
      return;
    }
    if (page.caret.at === "draft") {
      classList.remove("is-off", "is-new");
      this.caret.go(caretIn(page, main, page.caret.index, frame), { cut: true });
      return;
    }
    let to = { x: frame.margin, y: frame.foot, size: FOOT_CARET };
    if (page.caret.at === "end" && main) {
      const { size, end } = main;
      const stop = isQuestion(page.main.at(-1))
        ? 0
        : STOP.gap * size + sideOf(size) * (page.mass ?? 1);
      const gap = page.stopAt === "main" ? stop + size * 0.13 : size * 0.09;
      to = { x: end.x + gap, y: end.y, size };
    }
    const { at } = this.caret;
    const away = Math.abs(at.x - to.x) + Math.abs(at.y - to.y) + Math.abs(at.size - to.size);
    if (this.caret.isPlaced && away < 1) {
      classList.remove("is-off");
      return;
    }
    // It leaves while something is being said, and is back when it is your turn.
    classList.add("is-off");
    const wait = this.press.still || isQuick ? 60 : Math.max(240, settled - 260);
    this.after("caret", wait, () => {
      this.caret.go(to, { cut: true });
      classList.remove("is-off", "is-new");
      // Read back so that the blinking starts again.
      void this.parts.caret.offsetWidth;
      classList.add("is-new");
      this.press.wake();
    });
  }
  hideCaret(after: number): void {
    this.after("caret", after, () => this.parts.caret.classList.add("is-off"));
  }

  destroy(): void {
    for (const timer of this.timers.values()) clearTimeout(timer);
    this.timers.clear();
  }
  private after(mark: "stop" | "caret", ms: number, run: () => void): void {
    clearTimeout(this.timers.get(mark));
    this.timers.set(mark, setTimeout(run, ms));
  }
}

const isQuestion = (token: Token | undefined): token is Token => token?.text.endsWith("?") ?? false;

/** A question mark brings its own dot: the full stop takes its place. Offset from the text's end. */
function dotOf(token: Token, size: number): number {
  const { centres, width } = shapeOf(token, size);
  return ((centres.at(-1) ?? width) - width) * size - sideOf(size) / 2;
}

/** Where the caret stands in a draft: between the letters, or after the space. */
function caretIn(
  page: Page,
  main: Setting | null,
  index: number,
  frame: Frame,
): { x: number; y: number; size: number } {
  const i = page.main.findLastIndex((token) => (token.offset ?? 0) <= index);
  const token = page.main[i];
  const at = main?.places[i];
  if (!main || !token || !at) return { x: frame.margin, y: frame.top + 90, size: main?.size ?? 90 };
  const { size } = main;
  const n = index - (token.offset ?? 0);
  if (n > token.text.length)
    return { x: at.x + at.width + wordSpace(size) * size * 0.92, y: at.y, size };
  const { centres, width } = shapeOf(token, size);
  const between = ((centres[n - 1] ?? 0) + (centres[n] ?? 0)) / 2 - 0.02;
  const edge = n === 0 ? -0.045 : n >= centres.length ? width + 0.015 : between;
  return { x: at.x + edge * size, y: at.y, size };
}
