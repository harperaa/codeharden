import { type Box, clamp, type Point, shortTurn, type Vec3 } from "./math";
import { type Line, type Place, pointAt, type Space } from "./space";
import type { Reach } from "./strand";

/** Finds ways around the words: no string may ever run behind a line of text. */

/** Whether a straight piece passes a rectangle (with `margin` around it). */
export function crosses(a: Point, b: Point, box: Box, margin = 0): boolean {
  let from = 0;
  let to = 1;
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const sides: [direction: number, distance: number][] = [
    [-dx, a.x - (box.left - margin)],
    [dx, box.right + margin - a.x],
    [-dy, a.y - (box.top - margin)],
    [dy, box.bottom + margin - a.y],
  ];
  for (const [direction, distance] of sides) {
    if (Math.abs(direction) < 1e-9) {
      if (distance < 0) return false;
      continue;
    }
    const t = distance / direction;
    if (direction < 0) from = Math.max(from, t);
    else to = Math.min(to, t);
    if (from > to) return false;
  }
  return true;
}
export const blocked = (a: Point, b: Point, boxes: Box[], margin = 0) =>
  boxes.some((box) => crosses(a, b, box, margin));
export const touches = (points: Point[], boxes: Box[], margin = 0) =>
  points.some((point, i) => i > 0 && blocked(points[i - 1] as Point, point, boxes, margin));

const ends = (space: Space, line: Line): [Point, Point] => [
  space.project(line.near),
  space.project(line.far),
];
/** How much of a piece can be seen, in pixels. */
function visible(space: Space, a: Point, b: Point): number {
  let inside = 0;
  for (let i = 1; i <= 20; i++) {
    const x = a.x + ((b.x - a.x) * i) / 20;
    const y = a.y + ((b.y - a.y) * i) / 20;
    if (x > 0 && x < space.width && y > 0 && y < space.height) inside++;
  }
  return (inside / 20) * Math.hypot(b.x - a.x, b.y - a.y);
}

/** How far the round shape that just holds a box reaches past its sides. */
const AROUND = 2 ** (1 / 2.5);
/**
 * Whether a piece stays out of the round shape around a box. Were it only the box, all strings
 * would lean on its four corners; this way they keep their distance from one another.
 */
function staysAround(a: Point, b: Point, box: Box): boolean {
  const x = (box.left + box.right) / 2;
  const y = (box.top + box.bottom) / 2;
  const halfWidth = ((box.right - box.left) / 2) * AROUND + 6;
  const halfHeight = ((box.bottom - box.top) / 2) * AROUND + 6;
  for (let i = 0; i <= 40; i++) {
    const u = Math.abs((a.x + ((b.x - a.x) * i) / 40 - x) / halfWidth);
    const v = Math.abs((a.y + ((b.y - a.y) * i) / 40 - y) / halfHeight);
    if (u < 1 && v < 1 && u ** 2.5 + v ** 2.5 < 1) return false;
  }
  return true;
}

/**
 * The place nearest to `angle` from which a string passes the words without crossing them. Seen
 * in depth its far part leans towards the middle, so touching the rim alone is not enough.
 */
export function clearPlace(space: Space, angle: number, words: Box): Omit<Place, "depth"> {
  const furthest = space.narrow ? 260 : 460;
  const enough = Math.min(space.width, space.height) * 0.3;
  let best = { cost: Number.POSITIVE_INFINITY, angle, offset: 0 };
  for (let step = 0; step <= 24; step++) {
    const turn = Math.ceil(step / 2) * 0.09 * (step % 2 ? 1 : -1);
    if (Math.abs(turn) * 240 >= best.cost) break;
    for (let offset = 0; offset <= furthest; offset += 8) {
      const cost = Math.abs(turn) * 240 + offset;
      if (cost >= best.cost) break;
      const [a, b] = ends(space, space.layOut({ angle: angle + turn, offset, depth: 0 }));
      if (crosses(a, b, words, 10) || !staysAround(a, b, words)) continue;
      if (visible(space, a, b) >= enough) best = { cost, angle: angle + turn, offset };
      break;
    }
  }
  return best;
}

/**
 * A string that needs you walks round the rim to where its answers begin, and is drawn in from
 * there: the place from which both of its arms reach the answers without touching a word.
 */
export function placeToAsk(space: Space, home: number, point: Point, lines: Box[]): Reach {
  const pull = clamp(space.width * 0.15, 46, 230);
  const margin = space.narrow ? 1 : 7;
  let best: (Reach & { cost: number }) | null = null;
  for (let degrees = 96; degrees <= 264; degrees += 4)
    for (let offset = 0; offset <= 340; offset += space.narrow ? 8 : 20) {
      const angle = (degrees / 180) * Math.PI;
      const line = space.layOut({ angle, offset, depth: 0 });
      const [a, b] = ends(space, line);
      const { along, distance } = space.nearest(line, point.x, point.y);
      if (along < 0.12 || along > 0.85) continue;
      if (blocked(point, a, lines, margin) || blocked(point, b, lines, margin)) continue;
      const seen =
        Math.min(visible(space, point, a), 520) + Math.min(visible(space, point, b), 520);
      const cost =
        Math.abs(distance - pull) * 1.1 - seen * 0.5 + Math.abs(shortTurn(angle - home)) * 12;
      if (!best || cost < best.cost) best = { cost, angle, offset, along, ...point };
    }
  return best ?? { angle: Math.PI, offset: 60, along: 0.5, ...point };
}
/** Whether a place found earlier still keeps clear of the words. */
export function stillClear(space: Space, reach: Reach, lines: Box[]): boolean {
  const [a, b] = ends(space, space.layOut({ ...reach, depth: 0 }));
  const margin = space.narrow ? 1 : 5;
  return !blocked(reach, a, lines, margin) && !blocked(reach, b, lines, margin);
}

/** From a place on a string to a point on the glass, just in front of the words. */
export function bendTo(space: Space, line: Line, along: number, point: Point): Vec3 {
  const to = space.unproject(point.x, point.y, -24);
  const from = pointAt(line, along);
  return [to[0] - from[0], to[1] - from[1], to[2] - from[2]];
}
