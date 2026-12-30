import type { Look } from "./look";
import { type Box, easeOut, lerp, type Point, smooth } from "./math";
import { WIRE_FLOATS } from "./renderer";
import { touches } from "./route";
import type { Space } from "./space";
import type { LooseEnd, Strand } from "./strand";

/**
 * A string that has broken: steel wire springs back and curls. One part stays with main, the
 * other, with the work still on it, hangs into the opening and ends beside its question.
 */
const PIECES = 90;
const CURL_NEAR = 0.86;
const CURL_FAR = 1.3;

interface Curl {
  /** 0 is still straight, 1 has sprung back entirely. */
  amount: number;
  turns: number;
  hand: number;
  /** Carries its middle aside, around the words. */
  belly: number;
}

/** A wire that bends more and more towards its loose end, which comes to lie at `end`. */
function curledWire(from: Point, breakAt: Point, end: Point, curl: Curl): Point[] {
  const length = Math.hypot(breakAt.x - from.x, breakAt.y - from.y);
  const direction = Math.atan2(breakAt.y - from.y, breakAt.x - from.x);
  const points: Point[] = [];
  let { x, y } = from;
  for (let i = 0; i <= PIECES; i++) {
    const s = i / PIECES;
    const bend = 0.35 * s * s + curl.turns * Math.PI * 2 * s ** 9;
    const heading = direction + curl.hand * curl.amount * bend;
    points.push({ x, y });
    x += (Math.cos(heading) * length) / PIECES;
    y += (Math.sin(heading) * length) / PIECES;
  }
  // The whole is carried over so that its loose end is where it should be.
  const last = points[PIECES] as Point;
  const missX = end.x - last.x;
  const missY = end.y - last.y;
  return points.map((point, i) => {
    const s = i / PIECES;
    const share = smooth(s);
    const aside = curl.belly * curl.amount * Math.sin(Math.PI * Math.min(1, s * 1.08)) ** 2;
    return { x: point.x + missX * share + aside, y: point.y + missY * share };
  });
}

function anchors(space: Space, strand: Strand) {
  const near = space.project(strand.line.near);
  const far = space.project(strand.line.far);
  const share = space.foreshorten(strand.line, strand.broken?.along ?? 0.5);
  return {
    near,
    far,
    breakAt: { x: lerp(near.x, far.x, share), y: lerp(near.y, far.y, share) },
  };
}

/** Places a loose end could rest at, the better ones cheaper. */
function restingPlaces(space: Space, words: Box, breakAt: Point, answersY: number | null) {
  const places: (Point & { cost: number })[] = [];
  if (answersY !== null) {
    if (!space.narrow)
      for (const gap of [22, 34, 48, 66, 90])
        places.push(
          { x: words.right + gap, y: answersY, cost: 0 },
          { x: words.left - gap, y: answersY, cost: 30 },
        );
    for (const above of [34, 46, 60, 80])
      for (const share of [0.86, 0.72, 0.5, 0.3, 0.14])
        places.push({
          x: lerp(words.left, words.right, share),
          y: words.top - above,
          cost: space.narrow ? 0 : 240,
        });
  }
  for (const reach of [70, 110, 160])
    for (let i = 0; i < 12; i++) {
      const angle = (i / 12) * Math.PI * 2;
      places.push({
        x: breakAt.x + Math.cos(angle) * reach,
        y: breakAt.y + Math.sin(angle) * reach,
        cost: answersY === null ? reach : 900,
      });
    }
  return places.filter(
    ({ x, y }) => x > 12 && x < space.width - 12 && y > 12 && y < space.height - 12,
  );
}

/**
 * Where the loose end comes to rest: next to its answers (`answersY`) when they are in front of
 * you and there is room, else above the question, else near where it broke. Never over a word.
 */
export function restingEnd(
  space: Space,
  strand: Strand,
  words: Box,
  lines: Box[],
  answersY: number | null,
): LooseEnd {
  const { near, breakAt } = anchors(space, strand);
  const margin = space.narrow ? 6 : 13;
  let best: (LooseEnd & { cost: number }) | null = null;
  for (const place of restingPlaces(space, words, breakAt, answersY))
    for (const hand of [1, -1])
      for (const belly of [0, 40, -40, 90, -90, 150]) {
        const { x, y } = place;
        const away = Math.hypot(x - breakAt.x, y - breakAt.y);
        const cost = place.cost + away * 0.2 + Math.abs(belly) * 0.6 + (hand > 0 ? 0 : 12);
        if (best && cost >= best.cost) continue;
        const wire = curledWire(near, breakAt, place, { amount: 1, turns: CURL_NEAR, hand, belly });
        if (!touches(wire, lines, margin)) best = { cost, x, y, hand, belly };
      }
  return best ?? { ...breakAt, hand: 1, belly: 0 };
}

/** Whether the loose end still hangs clear after the words have changed. */
export function hangsClear(space: Space, strand: Strand, lines: Box[]): boolean {
  if (!strand.looseEnd) return false;
  const { near, breakAt } = anchors(space, strand);
  const { hand, belly } = strand.looseEnd;
  const curl = { amount: 1, turns: CURL_NEAR, hand, belly };
  return !touches(curledWire(near, breakAt, strand.looseEnd, curl), lines, space.narrow ? 4 : 9);
}

/** How far it has sprung back: at once, then it trembles before it lies still. */
function curlAt(strand: Strand, now: number): number {
  const { broken } = strand;
  if (!broken) return 0;
  const age = now - broken.at;
  const trembling = Math.exp(-age * 5.5) * Math.cos(age * 15) * (1 - smooth(age / 2.2));
  const sprung = age > 6 ? 1 : 1 - trembling;
  return broken.mending === null ? sprung : sprung * (1 - easeOut((now - broken.mending) / 0.6));
}

/**
 * Adds both parts to the wires of a picture from piece `count` on. Returns the new count and the
 * loose end, which carries the work.
 */
export function drawBroken(
  space: Space,
  strand: Strand,
  now: number,
  into: Float32Array,
  count: number,
  look: Look,
): Point & { count: number } {
  const { near, far, breakAt } = anchors(space, strand);
  const { tone } = strand;
  const target = {
    x: strand.pointX.value,
    y: strand.pointY.value,
    hand: strand.looseEnd?.hand ?? 1,
    belly: strand.looseEnd?.belly ?? 0,
  };
  const amount = curlAt(strand, now);
  const red = Math.min(1, tone.failed);
  let next = count;
  const put = (points: Point[], from: number, to: number, carriesWork: boolean) => {
    for (let i = 0; i < PIECES; i++) {
      const t = i / PIECES;
      const amber = carriesWork ? tone.asking * (0.25 + 0.75 * t ** 1.4) : 0;
      const seen = lerp(from, to, t) + amber * 0.7 + red * 0.6;
      const a = points[i] as Point;
      const b = points[i + 1] as Point;
      const channel = (c: 0 | 1 | 2) =>
        lerp(lerp(look.steel[c], look.asking[c], amber), look.failed[c], red);
      const opacity = Math.min(1, seen * strand.opacity);
      into.set(
        [a.x, a.y, b.x, b.y, channel(0), channel(1), channel(2), opacity],
        next * WIRE_FLOATS,
      );
      next++;
    }
  };
  const loose = curledWire(
    near,
    breakAt,
    { x: lerp(breakAt.x, target.x, amount), y: lerp(breakAt.y, target.y, amount) },
    { amount, turns: CURL_NEAR, hand: target.hand, belly: target.belly },
  );
  const kept = curledWire(
    far,
    breakAt,
    {
      x: lerp(breakAt.x, lerp(far.x, breakAt.x, 0.52) + 26 * target.hand, amount),
      y: lerp(breakAt.y, lerp(far.y, breakAt.y, 0.52) + 34, amount),
    },
    { amount, turns: CURL_FAR, hand: -target.hand, belly: 0 },
  );
  const strength = look.ink ? 0.5 : 0.34;
  put(loose, strength * 0.8, strength * 1.5, true);
  put(kept, strength * 0.5, strength * 0.9, false);
  return { count: next, ...(loose[PIECES] as Point) };
}
