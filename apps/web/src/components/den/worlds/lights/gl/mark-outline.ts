import type { Vector2Tuple } from "three";
import { PIECE } from "../scene/plan";

/** CodeDen's mark (`apps/web/public/favicon.svg`): the finished form of every piece of work. */
const LEFT_HALF =
  "M15.04 5.78L10.7 5.78A1.04 1.04 0 0 0 9.8 6.3L4.5 15.48A1.04 1.04 0 0 0 4.5 16.52L9.8 25.7A1.04 1.04 0 0 0 10.7 26.22L15.04 26.22L15.04 21.54L13.1 21.54A0.52 0.52 0 0 1 12.65 21.28L9.75 16.26A0.52 0.52 0 0 1 9.75 15.74L12.65 10.72A0.52 0.52 0 0 1 13.1 10.46L15.04 10.46Z";
const RIGHT_HALF =
  "M16.96 5.78L21.3 5.78A1.04 1.04 0 0 1 22.2 6.3L27.5 15.48A1.04 1.04 0 0 1 27.5 16.52L22.2 25.7A1.04 1.04 0 0 1 21.3 26.22L16.96 26.22Z";
const HOLE =
  "M19.32 12.22A0.42 0.42 0 0 1 20.1 12.01L22.25 15.74A0.52 0.52 0 0 1 22.25 16.26L20.1 19.99A0.42 0.42 0 0 1 19.32 19.78Z";

/** The mark is 23.3 units wide in the file and as wide as a piece of work here. */
const SCALE = PIECE.width / 23.3;
/** Half the height of the mark, and half the gap between its halves, in the file's units. */
const APOTHEM = 10.22;
const HALF_GAP = 0.97;

export type Point = Vector2Tuple;

/** Turns an SVG arc (round, less than half a turn) into four short lines. */
function arcPoints(from: Point, args: number[]): Point[] {
  const [radius = 1, , , , sweep, endX = 0, endY = 0] = args;
  const [x0, y0] = from;
  const dx = endX - x0;
  const dy = endY - y0;
  const chord = Math.hypot(dx, dy);
  const rise = Math.sqrt(Math.max(0, radius * radius - (chord * chord) / 4)) * (sweep ? 1 : -1);
  const cx = (x0 + endX) / 2 - (dy / chord) * rise;
  const cy = (y0 + endY) / 2 + (dx / chord) * rise;
  const start = Math.atan2(y0 - cy, x0 - cx);
  let turn = Math.atan2(endY - cy, endX - cx) - start;
  if (sweep && turn < 0) turn += Math.PI * 2;
  if (!sweep && turn > 0) turn -= Math.PI * 2;
  return [1, 2, 3, 4].map((k): Point => {
    const angle = start + (turn * k) / 4;
    return [cx + Math.cos(angle) * radius, cy + Math.sin(angle) * radius];
  });
}

/** Reads one of the paths above into points, in metres around the mark's middle. */
function outline(path: string): Point[] {
  const corners: Point[] = [];
  const put = (point: Point) => {
    const last = corners.at(-1);
    if (!last || Math.hypot(last[0] - point[0], last[1] - point[1]) > 1e-3) corners.push(point);
  };
  for (const [, command, rest = ""] of path.matchAll(/([MLA])([^MLAZ]*)/g)) {
    const args = rest.trim().split(/\s+/).map(Number);
    const last = corners.at(-1);
    if (command === "A" && last) arcPoints(last, args).forEach(put);
    else put([args[0] ?? 0, args[1] ?? 0]);
  }
  const [first, last] = [corners[0], corners.at(-1)];
  if (first && last && Math.hypot(first[0] - last[0], first[1] - last[1]) < 1e-3) corners.pop();
  // Long edges get points along them, so they can fold back into the corners of a raw block.
  const points: Point[] = [];
  corners.forEach(([x, y], i) => {
    const [nextX, nextY] = corners[(i + 1) % corners.length] ?? [x, y];
    const parts = Math.hypot(nextX - x, nextY - y) > 4.2 ? 8 : 1;
    for (let k = 0; k < parts; k++)
      points.push([x + ((nextX - x) * k) / parts, y + ((nextY - y) * k) / parts]);
  });
  return points.map(([x, y]): Point => [(x - 16) * SCALE, (16 - y) * SCALE]);
}

const signedArea = (points: Point[]) =>
  points.reduce((sum, [x, y], i) => {
    const [nextX, nextY] = points[(i + 1) % points.length] ?? [x, y];
    return sum + (x * nextY - nextX * y) / 2;
  }, 0);

/** The outlines of the mark, each wound the way a solid needs it. */
export function markOutlines(): { shape: Point[]; hole: Point[] | null }[] {
  const wound = (path: string, clockwise: boolean) => {
    const points = outline(path);
    return signedArea(points) < 0 === clockwise ? points : points.reverse();
  };
  return [
    { shape: wound(LEFT_HALF, false), hole: null },
    { shape: wound(RIGHT_HALF, false), hole: wound(HOLE, true) },
  ];
}

/** Moves an outline inwards by `by` metres: the chamfer that catches the light. */
export function inset(points: Point[], by: number): Point[] {
  const normal = (from: Point, to: Point): Point => {
    const length = Math.hypot(to[0] - from[0], to[1] - from[1]) || 1;
    return [-(to[1] - from[1]) / length, (to[0] - from[0]) / length];
  };
  return points.map((point, i): Point => {
    const before = points[(i + points.length - 1) % points.length] ?? point;
    const after = points[(i + 1) % points.length] ?? point;
    const a = normal(before, point);
    const b = normal(point, after);
    const middle: Point = [a[0] + b[0], a[1] + b[1]];
    const length = Math.hypot(...middle) || 1;
    const sharpness = Math.max(0.3, (a[0] * middle[0] + a[1] * middle[1]) / length);
    const reach = Math.min(2, 1 / sharpness) * by;
    return [point[0] + (middle[0] / length) * reach, point[1] + (middle[1] / length) * reach];
  });
}

/**
 * Where a point of the finished mark is on the raw block it is cut from: the outside goes out to
 * the block, the gap down the middle closes, and the hole shrinks to nothing.
 */
export function onRawBlock([x, y]: Point, part: "shape" | "hole"): Point {
  if (part === "hole") return [0.9, 0];
  const halfWidth = PIECE.width / 2;
  const halfHeight = PIECE.height / 2;
  const across = (Math.abs(x) * 0.866 + Math.abs(y) * 0.5) / (APOTHEM * SCALE);
  const upright = Math.abs(y) / (APOTHEM * SCALE);
  const outside = Math.abs(x) > HALF_GAP * SCALE && Math.max(across, upright) > 0.93;
  if (!outside) return [0, Math.max(-halfHeight, Math.min(halfHeight, y))];
  const k = Math.min(
    halfWidth / Math.max(1e-3, Math.abs(x)),
    halfHeight / Math.max(1e-3, Math.abs(y)),
  );
  return [x * k, y * k];
}
