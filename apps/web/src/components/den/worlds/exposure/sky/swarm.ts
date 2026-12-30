import { ease } from "./animator";
import { fromPole, type Layout, toPole } from "./layout";
import type { LightList } from "./lights";
import { clamp, mix, type Point, seeded, TAU } from "./math";
import type { Light } from "./palette";

/** A point of light that was part of a letter. */
export interface LetterPoint {
  x: number;
  y: number;
  /** When it lets go of its letter, 0..1 from the first to the last. */
  late: number;
  /** Its brightness and its circle, both by chance. */
  bright: number;
  lane: number;
}

interface Flight {
  radius: number;
  angle: number;
  turn: number;
  circle: number;
  path: Point[];
  done: boolean;
}

/** The letters of a sentence on their way into the sky, where they become one new star. */
export interface Swarm {
  workId: string;
  points: LetterPoint[];
  /** What each point is doing, made as it sets off. */
  flights: Map<LetterPoint, Flight>;
  at: number;
  arrived: () => void;
}

/** How long the last letter waits, how long one point's way takes, and the length of its trail. */
const SPREAD_MS = 620;
const TRIP_MS = 2350;
const TRAIL = 7;

export interface SwarmTarget {
  layout: Layout;
  radius: number;
  angle: number;
  color: Light;
}

function depart(point: LetterPoint, { layout, radius, angle }: SwarmTarget): Flight {
  const inHub = layout.hub > 0;
  const [from, start] = toPole(layout, point.x, point.y);
  let turn = (((angle - start) % TAU) + TAU) % TAU;
  // Every point travels far enough to be seen turning with the sky.
  if (turn < (inHub ? 2.7 : 1.2)) turn += TAU;
  // Circles on both sides of the star's own, but never through the conversation.
  const spread = inHub ? 125 : 60;
  const inner = Math.max(layout.hub, radius - spread);
  const circle = mix(inner, Math.max(radius + spread, inner + 1.8 * spread), point.lane);
  return { radius: from, angle: start, turn, circle, path: [], done: false };
}

/**
 * It joins the turning: clockwise around the still point, as everything here moves, widening to its
 * own circle and closing on the star at now.
 */
function place(flight: Flight, target: SwarmTarget, u: number): Point {
  const widen = ease.soft(clamp(u / 0.42));
  const close = ease.soft(clamp((u - 0.45) / 0.55));
  const radius = mix(mix(flight.radius, flight.circle, widen), target.radius, close);
  const turned = ease.soft(u) * 0.55 + u * u * u * 0.45;
  return fromPole(target.layout, radius, flight.angle + flight.turn * turned);
}

/** Draws the sentence in flight and returns how much of it has arrived, 0..1. */
export function drawSwarm(
  swarm: Swarm,
  target: SwarmTarget,
  now: number,
  lists: { sky: LightList; front: LightList },
): number {
  const { layout, color } = target;
  const ms = now - swarm.at;
  const small = layout.hub === 0;
  let arrived = 0;
  for (const point of swarm.points) {
    let flight = swarm.flights.get(point);
    if (flight?.done) {
      arrived++;
      continue;
    }
    const u = clamp((ms - point.late * SPREAD_MS) / TRIP_MS);
    if (u <= 0) {
      const letter: Point = [point.x, point.y];
      lists.front.point(letter, color, 1.15 * clamp(ms / 240), { size: 0.55 });
      continue;
    }
    if (!flight) {
      flight = depart(point, target);
      swarm.flights.set(point, flight);
    }
    flight.done = u >= 1;
    const at = place(flight, target, u);
    flight.path.push(at);
    if (flight.path.length > TRAIL) flight.path.shift();
    // Below the horizon it is still in front of the ground; above it, it belongs to the sky.
    const list = small && at[1] > layout.horizon - 4 ? lists.front : lists.sky;
    drawTrail(flight.path, point, u, { list, color, small });
  }
  return arrived / Math.max(1, swarm.points.length);
}

/** Each point leaves its own short trail, some bright and most faint: the sentence, exposed. */
function drawTrail(
  path: Point[],
  point: LetterPoint,
  u: number,
  { list, color, small }: { list: LightList; color: Light; small: boolean },
): void {
  const inFlight = 0.1 + 1.25 * point.bright ** 5 + 0.55 * u ** 6;
  const strength = mix(1.3, inFlight, Math.min(1, u * 3.4)) * (small ? 0.6 : 1);
  const size = (small ? 0.36 : 0.5) + 0.25 * point.bright;
  for (let i = 1; i < path.length; i++) {
    const from = path[i - 1];
    const to = path[i];
    if (from && to) list.streak(from, to, color, strength * (i / path.length) ** 1.4, { size });
  }
  const head = path.at(-1);
  if (head && point.bright > 0.78) list.point(head, color, strength * 0.9, { size: 0.85 });
}

/** Takes some of the places on a line's strokes as points that let go from left to right. */
export function pointsOf(places: Point[], limit: number): LetterPoint[] {
  const random = seeded(places.length * 7919);
  const shuffled = places
    .map((place) => ({ place, order: random() }))
    .sort((a, b) => a.order - b.order)
    .slice(0, limit);
  const across = shuffled.map(({ place }) => place[0]);
  const left = Math.min(...across);
  const width = Math.max(1, Math.max(...across) - left);
  return shuffled.map(({ place: [x, y] }) => ({
    x,
    y,
    late: ((x - left) / width) * 0.55 + random() * 0.45,
    bright: random(),
    lane: random(),
  }));
}
