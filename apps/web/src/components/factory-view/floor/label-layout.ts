/**
 * Where the crew's labels go (#476). Each figure has one label over its head; this places them so
 * that no two ever cover each other. Labels are placed in order of importance: the figure you
 * point at, then whoever needs you, then failures, then the rest. Each takes the best free spot
 * among a few around its figure (to the right or left of a thin line up from its head, one or
 * more rows up), and prefers spots that don't cover other figures. One that finds none is left
 * out until there is room, except where a person is needed: that label always shows, and waits at
 * the nearest free place with a pointer while its figure is out of view or hemmed in.
 *
 * Labels stay put: a label keeps its spot until something more important takes it, one that was
 * left out waits a moment before it comes back, and a move to another spot glides.
 */

export interface LabelInput {
  key: string;
  /** The top of the figure's head, and its feet, in CSS pixels. */
  x: number;
  y: number;
  footY: number;
  inView: boolean;
  /** The label's measured size; 0 while it is unknown. */
  w: number;
  h: number;
  /** Higher places first. */
  rank: number;
  /** Never left out; kept at the edge while its figure is out of view. */
  always: boolean;
}

/** The view: its size, what panels cover at its sides, and the zoom in CSS pixels per unit. */
export interface LabelView {
  width: number;
  height: number;
  left: number;
  right: number;
  u: number;
}

export interface LabelPlace {
  /** Its top left corner, relative to the figure's head. */
  dx: number;
  dy: number;
  shown: boolean;
  /** Pinned to the edge: which way its figure is, in radians (0 is right, down is positive). */
  toward: number | null;
}

interface Rect {
  x0: number;
  y0: number;
  x1: number;
  y1: number;
}

interface Memory {
  spot: number | null;
  dx: number;
  dy: number;
  /** When it was last left out. */
  hiddenAt: number;
}

/** The gap between a head and the lowest label, and between rows of labels. */
const LIFT = 9;
const ROW_GAP = 3;
const ROWS = 6;
/** How far the line up from the head is from the label's near end. */
const HOOK = 11;
/** Room kept between a label that wants a new spot and its neighbours. */
const MARGIN = 4;
/** A label that was left out stays out at least this long. */
const RETURN_S = 0.6;
const GLIDE_PER_S = 14;
/** The part of the view labels stay inside; the bottom clears the toolbar. */
const EDGE = { side: 10, top: 10, bottom: 78 };

const overlaps = (a: Rect, b: Rect, m: number) =>
  a.x0 < b.x1 + m && a.x1 > b.x0 - m && a.y0 < b.y1 + m && a.y1 > b.y0 - m;

const shared = (a: Rect, b: Rect) =>
  Math.max(0, Math.min(a.x1, b.x1) - Math.max(a.x0, b.x0)) *
  Math.max(0, Math.min(a.y1, b.y1) - Math.max(a.y0, b.y0));

export class LabelLayout {
  private readonly memory = new Map<string, Memory>();
  private readonly rects = new Map<string, Rect>();
  private last = 0;

  /** The label under a point, if any. */
  at(x: number, y: number): string | null {
    for (const [key, r] of this.rects)
      if (x >= r.x0 && x <= r.x1 && y >= r.y0 && y <= r.y1) return key;
    return null;
  }

  /**
   * Places every label at time `t`. With `snap`, labels jump to their spots (reduced motion, or
   * no more frames to come).
   */
  place(
    labels: readonly LabelInput[],
    view: LabelView,
    t: number,
    snap: boolean,
  ): Map<string, LabelPlace> {
    const dt = Math.min(0.1, Math.max(0, t - this.last));
    this.last = t;
    const glide = snap ? 1 : 1 - Math.exp(-GLIDE_PER_S * dt);
    const out = new Map<string, LabelPlace>();
    this.rects.clear();
    const half = view.u * 0.2;
    const bodies = labels
      .filter((l) => l.inView)
      .map((l) => ({
        key: l.key,
        rect: { x0: l.x - half, x1: l.x + half, y0: l.y, y1: l.y + (l.footY - l.y) * 0.62 },
      }));
    const placed: Rect[] = [];
    const lines: Rect[] = [];
    // Equal ranks go top to bottom by key, not by position, so walking past changes nothing.
    const order = [...labels].sort((a, b) => b.rank - a.rank || (a.key < b.key ? -1 : 1));
    for (const l of order) {
      const was = this.memory.get(l.key);
      const mem: Memory = was ?? { spot: null, dx: 0, dy: 0, hiddenAt: Number.NEGATIVE_INFINITY };
      this.memory.set(l.key, mem);
      if (l.w === 0 || (!l.inView && !l.always)) {
        this.leaveOut(l, mem, t, out);
        continue;
      }
      if (!this.inside(l, view)) {
        if (l.always) this.pin(l, mem, view, placed, out);
        else this.leaveOut(l, mem, t, out);
        continue;
      }
      const spot = this.choose(l, mem, view, placed, lines, bodies);
      if (spot === null && l.always) {
        this.pin(l, mem, view, placed, out);
        continue;
      }
      if (spot === null || (!l.always && t - mem.hiddenAt < RETURN_S && mem.spot === null)) {
        this.leaveOut(l, mem, t, out);
        continue;
      }
      const goal = offsetOf(spot, l);
      // A label that just came in starts at its spot instead of gliding there.
      const fresh = mem.spot === null;
      mem.spot = spot;
      mem.dx = fresh ? goal.dx : approach(mem.dx, goal.dx, glide);
      mem.dy = fresh ? goal.dy : approach(mem.dy, goal.dy, glide);
      const rect = rectOf(l, goal);
      placed.push(rect);
      lines.push({ x0: l.x - 1, x1: l.x + 1, y0: rect.y1, y1: l.y });
      this.rects.set(l.key, rect);
      out.set(l.key, { dx: mem.dx, dy: mem.dy, shown: true, toward: null });
    }
    const keys = new Set(labels.map((l) => l.key));
    for (const key of this.memory.keys()) if (!keys.has(key)) this.memory.delete(key);
    return out;
  }

  private leaveOut(l: LabelInput, mem: Memory, t: number, out: Map<string, LabelPlace>): void {
    if (mem.spot !== null) mem.hiddenAt = t;
    mem.spot = null;
    out.set(l.key, { dx: mem.dx, dy: mem.dy, shown: false, toward: null });
  }

  private inside(l: LabelInput, view: LabelView): boolean {
    const { x0, y0, x1, y1 } = roomOf(view);
    return l.x > x0 && l.x < x1 && l.y > y0 - EDGE.top && l.y < y1;
  }

  /**
   * The best free spot: the lowest cost, with the one it has now favoured; null when each would
   * cover another label. A label that always shows may let its line cross another one, and may
   * go higher up, but it never covers another either.
   */
  private choose(
    l: LabelInput,
    mem: Memory,
    view: LabelView,
    placed: readonly Rect[],
    lines: readonly Rect[],
    bodies: readonly { key: string; rect: Rect }[],
  ): number | null {
    let best: number | null = null;
    let bestCost = Number.POSITIVE_INFINITY;
    const room = roomOf(view);
    const spots = (l.always ? 2 * ROWS : ROWS) * 2;
    for (let spot = 0; spot < spots; spot++) {
      const mine = spot === mem.spot;
      const rect = rectOf(l, offsetOf(spot, l));
      if (placed.some((r) => overlaps(rect, r, mine ? 0 : MARGIN))) continue;
      const line = { x0: l.x - 1, x1: l.x + 1, y0: rect.y1, y1: l.y };
      const crossed =
        placed.some((r) => overlaps(line, r, 0)) || lines.some((r) => overlaps(rect, r, 1));
      const outside = rect.x0 < room.x0 || rect.x1 > room.x1 || rect.y0 < room.y0;
      if (l.always ? outside : crossed) continue;
      let cost = Math.floor(spot / 2) + (spot % 2) * 0.3 - (mine ? 0.9 : 0);
      if (crossed) cost += 4;
      if (outside) cost += 6;
      for (const b of bodies)
        if (b.key !== l.key) {
          const area = (b.rect.x1 - b.rect.x0) * (b.rect.y1 - b.rect.y0);
          cost += 2.2 * Math.min(1, (2 * shared(rect, b.rect)) / Math.max(1, area));
        }
      if (cost < bestCost) {
        bestCost = cost;
        best = spot;
      }
    }
    return best;
  }

  /**
   * Holds a label at the place in view nearest to its figure that no other label takes, with a
   * pointer to where the figure is.
   */
  private pin(
    l: LabelInput,
    mem: Memory,
    view: LabelView,
    placed: Rect[],
    out: Map<string, LabelPlace>,
  ): void {
    const room = roomOf(view);
    const x = clamp(l.x - l.w / 2, room.x0, room.x1 - l.w);
    const y = clamp(l.y - l.h / 2, room.y0, room.y1 - l.h);
    const inward = x > (room.x0 + room.x1 - l.w) / 2 ? -1 : 1;
    const at = (col: number, row: number): Rect => {
      const x0 = x + inward * col * (l.w + MARGIN + 1);
      const y0 = y + row * (l.h + MARGIN + 1);
      return { x0, x1: x0 + l.w, y0, y1: y0 + l.h };
    };
    const free = (r: Rect) =>
      r.x0 >= room.x0 - 0.5 &&
      r.x1 <= room.x1 + 0.5 &&
      r.y0 >= room.y0 - 0.5 &&
      r.y1 <= room.y1 + 0.5 &&
      !placed.some((p) => overlaps(r, p, MARGIN));
    // Down and up from the nearest place, then in a column further in.
    let rect = at(0, 0);
    const rows = Math.ceil((room.y1 - room.y0) / (l.h + MARGIN + 1));
    search: for (let col = 0; col < 4; col++)
      for (let i = 0; i <= 2 * rows; i++) {
        const spot = at(col, i % 2 === 0 ? -i / 2 : (i + 1) / 2);
        if (!free(spot)) continue;
        rect = spot;
        break search;
      }
    placed.push(rect);
    this.rects.set(l.key, rect);
    mem.spot = null;
    mem.hiddenAt = Number.NEGATIVE_INFINITY;
    mem.dx = rect.x0 - l.x;
    mem.dy = rect.y0 - l.y;
    const toward = Math.atan2(l.y - (rect.y0 + l.h / 2), l.x - (rect.x0 + l.w / 2));
    out.set(l.key, { dx: mem.dx, dy: mem.dy, shown: true, toward });
  }
}

/** The part of the view labels stay in, clear of its edges, the toolbar and open panels. */
const roomOf = (view: LabelView): Rect => ({
  x0: view.left + EDGE.side,
  x1: view.width - view.right - EDGE.side,
  y0: EDGE.top,
  y1: view.height - EDGE.bottom,
});

/** A spot's place: even ones reach right from the line, odd ones left; every two, a row up. */
function offsetOf(spot: number, l: LabelInput): { dx: number; dy: number } {
  const row = Math.floor(spot / 2);
  return {
    dx: spot % 2 === 0 ? -HOOK : HOOK - l.w,
    dy: -LIFT - l.h - row * (l.h + ROW_GAP),
  };
}

const rectOf = (l: LabelInput, at: { dx: number; dy: number }): Rect => ({
  x0: l.x + at.dx,
  x1: l.x + at.dx + l.w,
  y0: l.y + at.dy,
  y1: l.y + at.dy + l.h,
});

const clamp = (v: number, a: number, b: number) => Math.min(Math.max(a, b), Math.max(a, v));
const approach = (from: number, to: number, k: number) =>
  Math.abs(to - from) < 0.5 ? to : from + (to - from) * k;
