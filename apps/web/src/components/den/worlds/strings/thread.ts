import { traceWords } from "./glyphs";
import type { Look } from "./look";
import { clamp, easeOut, lerp, smooth } from "./math";
import { WIRE_FLOATS, WIRE_PIECES } from "./renderer";

/**
 * Your sentence as one thread. The letters on screen are joined into a single line, letter after
 * letter. Its two ends fly to the edges of the screen, are caught there and wound in: the
 * lettering comes undone from both sides until the last letters in the middle pull straight.
 */
export interface Thread {
  points: ThreadPoint[];
  total: number;
  /** The heights the first and the last line of the sentence are pulled straight at. */
  firstY: number;
  lastY: number;
}
interface ThreadPoint {
  x: number;
  y: number;
  /** The height it is pulled straight at (its line's middle). */
  middle: number;
  /** The thread passes from one letter to the next here. */
  joint: boolean;
  /** How much thread there is up to it. */
  length: number;
}

/** Seconds it takes until the sentence is one straight string. */
export const WEAVING = 1.75;
/** The most points a thread has: long sentences are traced more coarsely. */
const POINTS = WIRE_PIECES * 0.8;
/** The least distance between two points, in pixels. */
const FINEST = 0.75;
/** A joint this long would cross other words: it only shows once it is nearly straight. */
const LONG_JOINT = 70;

export function threadOf(element: HTMLElement, root: HTMLElement): Thread | null {
  const lines = traceWords(element, root);
  const first = lines?.[0];
  const last = lines?.at(-1);
  if (!lines || !first || !last) return null;
  let around = 0;
  for (const { outlines } of lines)
    for (const outline of outlines)
      outline.forEach(([x, y], i) => {
        const before = outline[i - 1];
        if (before) around += Math.hypot(x - before[0], y - before[1]);
      });
  const spacing = Math.max(FINEST, around / POINTS);
  const points: ThreadPoint[] = [];
  let total = 0;
  for (const { outlines, middle } of lines)
    for (const outline of outlines)
      outline.forEach(([x, y], i) => {
        const before = points.at(-1);
        const step = before ? Math.hypot(x - before.x, y - before.y) : 0;
        if (i > 0 && step < spacing) return;
        total += step;
        points.push({ x, y, middle, joint: i === 0, length: total });
      });
  if (points.length < 20) return null;
  return { points, total, firstY: first.middle, lastY: last.middle };
}

/** Writes the thread as it is after `seconds` into `into`; returns how many pieces it has. */
export function drawThread(
  thread: Thread,
  seconds: number,
  into: Float32Array,
  look: Look,
  viewWidth: number,
): number {
  const done = clamp((seconds - 0.24) / (WEAVING - 0.24));
  const pulled = done ** 1.55;
  const half = thread.total / 2;
  // Up to here, from both ends, the thread has been pulled straight.
  const front = pulled * (half + 60);
  const loosening = Math.min(420, half * 0.6);
  const flown = easeOut(seconds / 0.42);
  const heat = smooth(seconds / 0.55);
  const opacity = smooth(seconds / 0.16) * lerp(0.6, 1, heat);
  const red = lerp(look.steel[0], look.bright[0], heat);
  const green = lerp(look.steel[1], look.bright[1], heat);
  const blue = lerp(look.steel[2], look.bright[2], heat);
  const { lastY } = thread;
  const leftY = lerp(thread.firstY, lastY, smooth(done));
  const room = Math.floor(into.length / WIRE_FLOATS) - 3;
  let count = 0;
  const put = (ax: number, ay: number, bx: number, by: number, alpha: number) => {
    into.set([ax, ay, bx, by, red, green, blue, alpha], count * WIRE_FLOATS);
    count++;
  };

  let start: { x: number; y: number } | null = null;
  let px = 0;
  let py = 0;
  for (const point of thread.points) {
    const fromLeft = point.length - front;
    const fromRight = thread.total - point.length - front;
    if (fromLeft < 0 || fromRight < 0 || count >= room) continue;
    const onLeft = fromLeft < fromRight;
    // How far this bit of a letter has come undone already.
    const undone = clamp(1 - Math.min(fromLeft, fromRight) / loosening) * clamp(pulled * 14);
    const k = smooth(undone);
    const straight = lerp(point.middle, onLeft ? leftY : lastY, k);
    const tremble = k * (1 - k) * Math.sin(point.length * 0.09 + seconds * 40) * 3.4;
    const x = point.x + (onLeft ? -1 : 1) * k * k * (60 + 150 * pulled);
    const y = lerp(point.y, straight, k ** 1.9) + tremble;
    if (start) {
      const long = Math.hypot(x - px, y - py) > LONG_JOINT;
      put(px, py, x, y, opacity * (point.joint ? clamp(long ? k * 3 - 2 : k * 5) : 1));
    } else start = { x, y };
    px = x;
    py = y;
  }
  if (!start) {
    put(-60, lastY, viewWidth + 60, lastY, 1);
    return count;
  }
  const { x, y } = start;
  put(lerp(x, -60, flown), lerp(y, leftY, flown), x, y, opacity);
  put(px, py, lerp(px, viewWidth + 60, flown), lerp(py, lastY, flown), opacity);
  return count;
}
