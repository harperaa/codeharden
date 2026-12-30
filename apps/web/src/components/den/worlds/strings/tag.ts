import { make } from "./dom";
import type { Instrument } from "./instrument";
import { type Box, clamp, lerp, type Point } from "./math";
import type { WordsPlace } from "./reaching";
import { crosses } from "./route";
import type { Space } from "./space";
import type { Stage } from "./stage";
import type { Strand } from "./strand";

interface Saying {
  text: string;
  strand: Strand;
  shipped: boolean;
  seconds: number;
}
/** Where a tag stands: its top left corner, its size, and the direction it is written in. */
interface Spot extends Point {
  width: number;
  height: number;
  cos: number;
  sin: number;
}

/** Every saying stays at least this long, even when the next one waits. */
const SHORTEST_MS = 1300;
/** Steeper than this (as a sine) a line of text is no longer easy to read. */
const STEEPEST = 0.56;
const GAP = 9;
/** Where along the string to try, from the middle outwards. */
const SHARES = [0.5, 0.42, 0.58, 0.34, 0.66, 0.26, 0.74, 0.2, 0.8];

export interface TagOptions {
  space: Space;
  it: Instrument;
  stage: Stage;
  place: () => WordsPlace;
}

/**
 * A few words beside a string, once, at the moment something becomes true about it: what has just
 * shipped, or that the scout has just found something. Written along the string where it runs
 * flat enough, then it goes.
 */
export class Tag {
  readonly element = make("p", "tag", { role: "status" });
  private waiting: Saying[] = [];
  private current: Saying | null = null;
  private since = 0;
  private timer = 0;

  constructor(private readonly given: TagOptions) {}

  destroy(): void {
    clearTimeout(this.timer);
  }
  clear(): void {
    clearTimeout(this.timer);
    this.waiting = [];
    this.hide();
  }

  say = (
    text: string,
    strand: Strand,
    { shipped = false, seconds }: { shipped?: boolean; seconds: number },
  ): void => {
    this.waiting = [...this.waiting.slice(-1), { text, strand, shipped, seconds }];
    const left = SHORTEST_MS - (performance.now() - this.since);
    if (!this.current || left <= 0) {
      this.next();
      return;
    }
    clearTimeout(this.timer);
    this.timer = window.setTimeout(this.next, left);
  };

  private hide(): void {
    this.current = null;
    this.element.classList.remove("shown");
    this.given.stage.clearings.tag = null;
    this.given.stage.request();
  }

  private next = (): void => {
    clearTimeout(this.timer);
    const saying = this.waiting.shift();
    if (!saying) {
      this.hide();
      return;
    }
    const { element } = this;
    const { stage, space } = this.given;
    element.className = saying.shipped ? "tag shipped" : "tag";
    element.textContent = saying.text;
    const spot = this.find(saying.strand);
    if (!spot) {
      this.next();
      return;
    }
    this.current = saying;
    this.since = performance.now();
    const { x, y, width, height, cos, sin } = spot;
    element.style.transform = `translate(${x}px, ${y}px) rotate(${Math.atan2(sin, cos)}rad)`;
    element.classList.add("shown");
    stage.clearings.tag = {
      x: x + (width / 2) * cos - (height / 2) * sin,
      y: y + (width / 2) * sin + (height / 2) * cos,
      halfWidth: width / 2,
      halfHeight: height / 2,
      cos,
      sin,
    };
    stage.request();
    // What has shipped leaves along its string, towards main.
    if (saying.shipped && !space.still)
      element.animate(
        [
          { translate: "0 0" },
          { translate: "0 0", offset: 0.6, easing: "ease-in" },
          { translate: `${cos * 30}px ${sin * 30}px` },
        ],
        { duration: saying.seconds * 1000 + 900 },
      );
    const shown = this.waiting.length ? SHORTEST_MS : saying.seconds * 1000;
    this.timer = window.setTimeout(this.next, shown);
  };

  private find(strand: Strand): Spot | null {
    const { space, place } = this.given;
    const { box, lines } = place();
    const words = [{ ...box, top: box.top - 6 }, ...lines];
    const near = space.project(strand.line.near);
    const far = space.project(strand.line.far);
    return this.along(strand, near, far, words) ?? this.level(strand, near, far, words);
  }
  private get margin(): number {
    return this.given.space.narrow ? 28 : 26;
  }
  /** The page keeps a few quiet links along the top (the tutorial's, the way out of the example). */
  private get top(): number {
    return this.margin + 28;
  }

  /** Written on the string itself, above it or below it, whichever is further from the words. */
  private along(strand: Strand, near: Point, far: Point, words: Box[]): Spot | null {
    const { element, margin, top } = this;
    const { space } = this.given;
    element.style.maxWidth = "none";
    element.style.whiteSpace = "nowrap";
    const width = element.offsetWidth;
    const height = element.offsetHeight;
    const forwards = far.x >= near.x ? 1 : -1;
    const length = Math.hypot(far.x - near.x, far.y - near.y) || 1;
    const cos = ((far.x - near.x) * forwards) / length;
    const sin = ((far.y - near.y) * forwards) / length;
    if (Math.abs(sin) > STEEPEST) return null;
    const sides = strand.normal[1] < 0 ? [-(height + GAP), GAP] : [GAP, -(height + GAP)];
    for (const share of SHARES)
      for (const side of sides) {
        const spot = {
          x: lerp(near.x, far.x, share) - (width / 2) * cos - side * sin,
          y: lerp(near.y, far.y, share) - (width / 2) * sin + side * cos,
          width,
          height,
          cos,
          sin,
        };
        const corners = cornersOf(spot);
        const inside = corners.every(
          ({ x, y }) =>
            x > margin && x < space.width - margin && y > top && y < space.height - margin,
        );
        if (inside && !overlaps(corners, words, 10)) return spot;
      }
    return null;
  }

  /** Too steep or too tight: level, in the open space closest to the string. */
  private level(strand: Strand, near: Point, far: Point, words: Box[]): Spot | null {
    const { element, margin, top } = this;
    const { space, it } = this.given;
    element.style.whiteSpace = "normal";
    element.style.maxWidth = `${space.narrow ? space.width - 2 * margin : 340}px`;
    const width = element.offsetWidth;
    const height = element.offsetHeight;
    const others = [...it.working.values()]
      .filter((other) => other !== strand && !other.broken)
      .flatMap((other) => piecesOf(other, space));
    const length = (far.x - near.x) ** 2 + (far.y - near.y) ** 2 || 1;
    let best: (Spot & { cost: number }) | null = null;
    for (let i = 0; i <= 14; i++)
      for (let j = 0; j <= 22; j++) {
        const x = lerp(margin, space.width - margin - width, i / 14);
        const y = lerp(top, space.height - margin - height, j / 22);
        const spot = { x, y, width, height, cos: 1, sin: 0 };
        if (overlaps(cornersOf(spot), words, 14)) continue;
        const box = { left: x, right: x + width, top: y, bottom: y + height };
        const mx = x + width / 2;
        const my = y + height / 2;
        const t = ((mx - near.x) * (far.x - near.x) + (my - near.y) * (far.y - near.y)) / length;
        const share = clamp(t, 0.12, 0.88);
        const away = Math.hypot(mx - lerp(near.x, far.x, share), my - lerp(near.y, far.y, share));
        const over = crosses(near, far, box, 8) ? 90 : 0;
        const crowded = others.filter(([a, b]) => crosses(a, b, box, 6)).length * 46;
        const cost = away + over + crowded + (space.narrow ? (x - margin) * 0.3 : 0);
        if (!best || cost < best.cost) best = { ...spot, cost };
      }
    return best;
  }
}

/** A string on screen as straight pieces: two while it is held in a bend. */
function piecesOf(strand: Strand, space: Space): [Point, Point][] {
  const near = space.project(strand.line.near);
  const far = space.project(strand.line.far);
  if (strand.bend.value < 0.3) return [[near, far]];
  const bead = { x: strand.beadX, y: strand.beadY };
  return [
    [near, bead],
    [bead, far],
  ];
}
function cornersOf({ x, y, width, height, cos, sin }: Spot): Point[] {
  const corners: [number, number][] = [
    [0, 0],
    [width, 0],
    [width, height],
    [0, height],
  ];
  return corners.map(([u, v]) => ({ x: x + u * cos - v * sin, y: y + u * sin + v * cos }));
}
const overlaps = (corners: Point[], boxes: Box[], margin: number) =>
  boxes.some((box) =>
    corners.some((corner, i) => crosses(corner, corners[(i + 1) % 4] as Point, box, margin)),
  );
