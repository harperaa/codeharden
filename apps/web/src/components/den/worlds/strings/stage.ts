import { onPageHidden, pageHidden } from "@/lib/page-hidden";
import { Pace } from "../../model/pace";
import { type Clearings, Composer, type Weaving } from "./compose";
import type { Instrument } from "./instrument";
import { hourAngle, readMeanings } from "./look";
import { clamp, Spring } from "./math";
import { Reaching, type WordsPlace } from "./reaching";
import type { Renderer } from "./renderer";
import type { Space } from "./space";
import { threadOf, WEAVING } from "./thread";

export interface StageOptions {
  space: Space;
  it: Instrument;
  renderer: Renderer | null;
  root: HTMLElement;
  canvas: HTMLCanvasElement;
  theme: () => "light" | "dark";
  place: WordsPlace;
  /** After every picture: what stands on the strings follows them. */
  onPicture: () => void;
  /** A picture couldn't be made: nothing more will come. */
  onBroken: (reason: unknown) => void;
}

/** The hour's hand turns this much before the light is drawn again, in radians. */
const HOUR_STEP = 0.0022;
/** Milliseconds from one light along the strings that are worked on to the next. */
const BREATH_MS = 7000;

/** Draws only when something moved: a request starts the loop, stillness ends it. */
export class Stage {
  /** Your head moves with the pointer a little, and the strings shift in depth. */
  readonly headX = new Spring(0, 0.7);
  readonly headY = new Spring(0, 0.7);
  readonly clearings: Clearings;
  readonly reaching: Reaching;
  private readonly composer: Composer;
  /** How far the strings have parted, how much light there is, and how dim the others are. */
  private readonly opened = new Spring(1, 0.36);
  private readonly veil = new Spring(1, 1.6);
  private readonly hush = new Spring(1, 1.2);
  private readonly openingY = new Spring(0, 0.62);
  private readonly openingHeight = new Spring(250, 0.62);
  private weavings: (Weaving & { done: (y: number) => void })[] = [];
  /** The frame that was asked for; -1 while waiting to ask for the next one. */
  private frame = 0;
  private pause = 0;
  private timer = 0;
  private last = 0;
  private hour: number;
  private breathedAt = performance.now();
  private lookKey = "";
  private readonly pace: Pace;
  private readonly offHidden: () => void;

  constructor(private readonly options: StageOptions) {
    const { space, it, renderer, root, place, theme } = options;
    this.hour = it.hour;
    this.clearings = { words: place.box, label: null, tag: null };
    this.reaching = new Reaching(space, it, place);
    this.composer = new Composer(space, it, this.reaching, renderer, readMeanings(root), theme());
    this.timer = window.setInterval(this.onTime, 250);
    this.offHidden = onPageHidden(this.request);
    this.pace = new Pace(options.canvas, options.onBroken);
    if (renderer) renderer.onRestored = this.request;
  }

  destroy(): void {
    cancelAnimationFrame(this.frame);
    clearTimeout(this.pause);
    clearInterval(this.timer);
    this.offHidden();
    this.pace.destroy();
    this.weavings = [];
  }

  /** Asks for a picture; when one is already coming, that one will do. */
  request = (): void => {
    if (this.frame || pageHidden()) return;
    if (performance.now() - this.last > 100) this.last = performance.now() - 16;
    this.ask();
  };
  private ask(): void {
    this.pace.asked();
    this.frame = requestAnimationFrame(this.draw);
  }

  /** The strings cross in one point and part around the words: how the world opens. */
  openUp(): void {
    this.veil.jump(0);
    this.veil.target = 1;
    if (!this.options.space.still) {
      this.opened.jump(0.02);
      this.opened.target = 1;
    }
    this.request();
  }
  /** Something else is shown from here on: the light comes up on it. */
  cut(): void {
    this.weavings = [];
    this.veil.jump(0);
    this.veil.target = 1;
    this.request();
  }

  /** The colours are read again (the theme changed). */
  recolour(): void {
    this.lookKey = "";
    this.request();
  }

  /** The strings give way to the words, or make room at once (`now`). */
  fit(place: WordsPlace, now = false): void {
    const { opening } = place;
    this.clearings.words = place.box;
    this.options.space.opening.halfWidth = opening.halfWidth;
    if (now) {
      this.openingY.jump(opening.y);
      this.openingHeight.jump(opening.halfHeight);
    } else {
      this.openingY.target = opening.y;
      this.openingHeight.target = opening.halfHeight;
    }
    this.reaching.changed(place, now);
    this.request();
  }

  /** Pulls the words of an element into one line, then calls `done` with its height. */
  weave(element: HTMLElement, done: (y: number) => void): boolean {
    const thread = threadOf(element, this.options.root);
    if (!thread) return false;
    this.weavings.push({ thread, elapsed: 0, done });
    this.request();
    return true;
  }

  /** What happens without an event. Between two of these nothing is drawn. */
  private onTime = (): void => {
    const { it, space } = this.options;
    const { engine } = it;
    const hour = hourAngle(engine.now(), engine.state.dayStart);
    if (Math.abs(hour - this.hour) > HOUR_STEP) this.request();
    if (space.still || pageHidden() || performance.now() - this.breathedAt < BREATH_MS) return;
    this.breathedAt = performance.now();
    if (it.breathe()) this.request();
  };

  private draw = (now: number): void => {
    this.frame = 0;
    const wait = this.pace.arrived();
    if (wait > 0) {
      this.next(wait);
      return;
    }
    try {
      this.picture(now);
      this.pace.drawn();
    } catch (error) {
      this.options.onBroken(error);
    }
  };
  private picture(now: number): void {
    const { it, renderer } = this.options;
    const seconds = clamp((now - this.last) / 1000, 0.001, 0.05);
    this.last = now;
    let busy = this.moveView(seconds);
    if (it.tick(seconds)) busy = true;
    if (this.pullThreads(seconds)) busy = true;
    if (it.moved) it.layOut();
    this.updateLook();
    this.composer.veil = this.veil.value;
    this.composer.hush = this.hush.value;
    const weavings: Weaving[] = this.weavings;
    renderer?.draw(this.composer.compose(weavings, this.clearings));
    this.options.onPicture();
    if (busy) this.next();
  }
  /** Sixty a second is plenty, also on a faster display. */
  private next(wait = 9): void {
    this.frame = -1;
    this.pace.asked(wait);
    this.pause = window.setTimeout(() => {
      this.frame = 0;
      if (!pageHidden()) this.ask();
    }, wait);
  }

  /** The view itself: how far it is open, where your head is, what hour it is. */
  private moveView(seconds: number): boolean {
    const { space, it } = this.options;
    const { opened, veil, hush, headX, headY, openingY, openingHeight } = this;
    hush.target = this.weavings.length ? 0.34 : 1;
    let moving = false;
    for (const spring of [opened, headX, headY, openingY, openingHeight]) {
      if (space.still) spring.jump(spring.target);
      if (spring.step(seconds)) moving = true;
    }
    let busy = moving;
    for (const spring of [veil, hush]) if (spring.step(seconds)) busy = true;
    space.opened = opened.value;
    space.headX = headX.value;
    space.headY = headY.value;
    space.opening.y = openingY.value;
    space.opening.halfHeight = openingHeight.value;
    if (moving) it.moved = true;

    this.hour = hourAngle(it.engine.now(), it.engine.state.dayStart);
    const turn = this.hour - it.hour;
    // A whole night may lie between two pictures: the lamp doesn't run after it.
    if (Math.abs(turn) > 3 || Math.abs(turn) < 0.0004) it.hour = this.hour;
    else {
      it.hour += turn * (1 - Math.exp(-seconds * 3));
      busy ||= Math.abs(turn) > 0.004;
    }
    return busy;
  }

  private pullThreads(seconds: number): boolean {
    if (!this.weavings.length) return false;
    for (const weaving of this.weavings) weaving.elapsed += seconds;
    const straight = this.weavings.filter((w) => w.elapsed >= WEAVING);
    this.weavings = this.weavings.filter((w) => w.elapsed < WEAVING);
    for (const { thread, done } of straight) done(thread.lastY);
    return true;
  }

  private updateLook(): void {
    const { it, theme, root } = this.options;
    const key = `${theme()}/${it.someone.value.toFixed(4)}`;
    if (key === this.lookKey) return;
    this.lookKey = key;
    this.composer.setLook(theme(), readMeanings(root));
  }
}
