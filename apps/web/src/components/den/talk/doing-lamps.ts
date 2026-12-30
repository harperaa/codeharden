import type { DoingAct } from "../model/engine";

/** The lamps stand in a square of so many by so many. */
const SIDE = 5;
const MIDDLE = 2;
/** About thirty pictures a second: more can't be seen in something this small. */
const GAP_MS = 30;

/** How bright the lamp at `x`, `y` burns after `t` seconds, 0..1. */
type Pattern = (x: number, y: number, t: number) => number;

const fade = (distance: number, sharp = 1.6) => Math.exp(-distance * distance * sharp);
const LINES = [5, 3, 4];
/** Where a lamp is along three lines of text, one after the other; -1 between the lines. */
function alongLines(x: number, y: number): number {
  if (y % 2 || x >= (LINES[y / 2] ?? 0)) return -1;
  return LINES.slice(0, y / 2).reduce((sum, n) => sum + n + 1, 0) + x;
}
const RING = [
  [1, 0],
  [2, 0],
  [3, 1],
  [3, 2],
  [2, 3],
  [1, 3],
  [0, 2],
  [0, 1],
];
const EDGE = [
  ...[0, 1, 2, 3, 4].map((x) => [x, 0]),
  ...[1, 2, 3, 4].map((y) => [4, y]),
  ...[3, 2, 1, 0].map((x) => [x, 4]),
  ...[3, 2, 1].map((y) => [0, y]),
];
const placeIn = (path: number[][], x: number, y: number) =>
  path.findIndex(([px, py]) => px === x && py === y);

/** One small moving picture for each thing somebody can be doing. */
const PATTERNS: Record<DoingAct, Pattern> = {
  // A thought that spreads from the middle, again and again.
  think: (x, y, t) => {
    const r = Math.hypot(x - MIDDLE, y - MIDDLE);
    return r > 2.3 ? 0 : 0.14 + 0.86 * (0.5 + 0.5 * Math.cos(t * 4 - r * 1.8)) ** 2;
  },
  // An eye that goes along the lines.
  read: (x, y, t) => {
    const at = alongLines(x, y);
    if (at < 0) return 0;
    const behind = ((t * 8) % 18) - at;
    return Math.max(0.36, behind < 0 ? fade(behind) : Math.exp(-behind * 0.4));
  },
  // A glass with the light running round in it.
  search: (x, y, t) => {
    if ((x === 3 && y === 3) || (x === 4 && y === 4)) return 0.75;
    const at = placeIn(RING, x, y);
    if (at < 0) return 0;
    const behind = (((t * 7 - at) % 8) + 8) % 8;
    return Math.max(0.42, Math.exp(-behind * 0.45));
  },
  // Lines that are being written, and then the next page.
  edit: (x, y, t) => {
    const at = alongLines(x, y);
    const head = (t * 6) % 21;
    if (at < 0 || head < at) return 0.1 * Number(at >= 0);
    if (head - at < 1) return 1;
    return head > 17 ? 0.72 * Math.max(0, 1 - (head - 17) / 3) : 0.72;
  },
  write: (x, y, t) => PATTERNS.edit(x, y, t * 1.5),
  // Arrows, one after the other: something runs.
  run: (x, y, t) => {
    const behind = (((x + Math.abs(y - MIDDLE) - t * 5) % 5) + 5) % 5;
    return 0.1 + 0.9 * Math.max(fade(behind, 0.9), fade(behind - 5, 0.9));
  },
  // From one to the other.
  ask: (x, y, t) => {
    const isSomebody = (x === 0 || x === 4) && y > 0 && y < 4;
    const at = 2 - 2.4 * Math.cos(t * 2.6);
    return Math.max(isSomebody ? 0.42 : 0, y === MIDDLE ? fade(x - at, 1.1) : 0);
  },
  // Something that is put together: its frame first, then what is in it.
  make: (x, y, t) => {
    const head = (t * 9) % 30;
    const end = head > 25 ? Math.max(0, 1 - (head - 25) / 4) : 1;
    const at = placeIn(EDGE, x, y);
    if (at >= 0) return head < at ? 0.08 : Math.max(0.6, Math.exp(-(head - at) * 0.6)) * end;
    return head > 17 + (y - 1) ? 0.95 * end : 0;
  },
  // Several, each on its own way.
  crew: (x, y, t) => {
    const near = [0, 1, 2].map((n) =>
      fade(
        Math.hypot(
          x - (MIDDLE + 2 * Math.sin(t * (1.1 + n * 0.23) + n * 2.1)),
          y - (MIDDLE + 2 * Math.cos(t * (0.9 + n * 0.31) + n * 1.3)),
        ),
        1.5,
      ),
    );
    return 0.1 + 0.9 * Math.max(...near);
  },
};
/** The moment that tells most, for whoever wants nothing to move. */
const STILL_AT: Record<DoingAct, number> = {
  think: 0,
  read: 1.2,
  search: 0.4,
  edit: 2.5,
  write: 1.7,
  run: 0.6,
  ask: 0.6,
  make: 2.6,
  crew: 1,
};

/**
 * A little board of lamps that shows what is being done. The lamps pass from one picture to the
 * next by themselves, since each only ever moves towards how bright it should be.
 */
export class DoingLamps {
  readonly element = document.createElement("canvas");
  private readonly levels = new Float32Array(SIDE * SIDE);
  private act: DoingAct = "think";
  private frame = 0;
  private drawnAt = 0;
  private began = 0;
  private isOn = false;

  constructor(private readonly isStill: () => boolean) {
    this.element.className = "den-doing-lamps";
    this.element.setAttribute("aria-hidden", "true");
  }

  show(act: DoingAct): void {
    if (act !== this.act) this.began = performance.now();
    this.act = act;
    this.start();
  }

  start(): void {
    this.isOn = true;
    if (!this.frame) this.frame = requestAnimationFrame(this.tick);
  }

  stop(): void {
    this.isOn = false;
    cancelAnimationFrame(this.frame);
    this.frame = 0;
    this.levels.fill(0);
  }

  private tick = (now: number): void => {
    this.frame = 0;
    if (!this.isOn) return;
    const still = this.isStill();
    if (!still) this.frame = requestAnimationFrame(this.tick);
    const gap = now - this.drawnAt;
    if (gap < GAP_MS && !still) return;
    this.drawnAt = now;
    const t = still ? STILL_AT[this.act] : (now - this.began) / 1000;
    this.draw(t, still ? 1 : 1 - Math.exp(-Math.min(gap, 100) / 70));
  };

  private draw(t: number, towards: number): void {
    const { element, levels } = this;
    const context = element.getContext("2d");
    const size = element.clientWidth;
    if (!context || !size) return;
    const pixels = Math.round(size * (window.devicePixelRatio || 1));
    if (element.width !== pixels) element.width = element.height = pixels;
    const style = getComputedStyle(element);
    const isSquare = style.getPropertyValue("--lamp").trim() === "square";
    const pattern = PATTERNS[this.act];
    const cell = pixels / SIDE;
    context.clearRect(0, 0, pixels, pixels);
    context.fillStyle = style.color;
    for (let i = 0; i < levels.length; i++) {
      const x = i % SIDE;
      const y = (i - x) / SIDE;
      const level = (levels[i] ?? 0) + (pattern(x, y, t) - (levels[i] ?? 0)) * towards;
      levels[i] = level;
      // Those that don't burn are still there: a board, not a few dots.
      context.globalAlpha = 0.14 + 0.86 * Math.min(1, level * 1.15);
      const half = cell * (0.24 + 0.2 * level);
      const [cx, cy] = [(x + 0.5) * cell, (y + 0.5) * cell];
      context.beginPath();
      if (isSquare) context.rect(cx - half, cy - half, half * 2, half * 2);
      else context.arc(cx, cy, half, 0, Math.PI * 2);
      context.fill();
    }
  }
}
