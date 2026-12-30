import { type Layout, reach } from "./layout";
import { clamp, mix, TAU } from "./math";
import type { Piece } from "./pieces";

/** How long a piece in flight is expected to stay in view, in minutes: its arc is placed for that. */
const AHEAD = 330;
const GOLDEN = 0.6180339887;

interface Placed {
  from: number;
  to: number;
  radius: number;
}

export interface LaneRequest {
  pieces: Piece[];
  layout: Layout;
  dayMinutes: number;
  /** The radii given earlier: an arc keeps its own. */
  kept: ReadonlyMap<string, number>;
  now: number;
  /** 0 with a few pieces in flight, 1 with many: a crowd needs the whole sky. */
  crowd: number;
}

/**
 * Gives every piece of work a radius of its own. Seeded, so it is the same each time; arcs whose
 * hours overlap keep their distance, and the distance shrinks gracefully when the sky fills.
 */
export function assignLanes(request: LaneRequest): Map<string, number> {
  const { layout, kept } = request;
  const lanes = new Map<string, number>();
  const placed: Placed[] = [];
  const place = (piece: Piece, radius: number) => {
    placed.push({ ...hours(piece), radius });
    lanes.set(piece.id, radius);
  };
  const pieces = [...request.pieces].sort((a, b) => a.from - b.from || a.seed - b.seed);
  for (const piece of pieces) {
    const radius = kept.get(piece.id);
    if (radius !== undefined) place(piece, radius);
  }
  for (const piece of pieces) {
    if (lanes.has(piece.id)) continue;
    const span = hours(piece);
    const neighbours = placed.filter((other) => meet(other, span, request.dayMinutes));
    const limit = farthest(piece, request);
    let best = layout.firstLane;
    let bestGap = -1;
    for (let attempt = 0; attempt < 60 && bestGap < layout.laneGap; attempt++) {
      const radius = mix(layout.firstLane, limit, (piece.seed + attempt * GOLDEN) % 1);
      const gap = Math.min(...neighbours.map((other) => Math.abs(other.radius - radius)), 1e9);
      if (gap > bestGap) {
        best = radius;
        bestGap = gap;
      }
    }
    place(piece, best);
  }
  return lanes;
}

/** The part of the turn in which an arc must keep clear of others. */
function hours({ from, since, end, journey }: Piece): { from: number; to: number } {
  const to = end === null ? Math.max(journey.goal, since + AHEAD) : journey.at(end) + 12;
  return { from: from - 25, to };
}

/** Whether two arcs pass the same part of the sky, also when one of them runs on past midnight. */
const meet = (a: { from: number; to: number }, b: { from: number; to: number }, day: number) =>
  [-day, 0, day].some((turn) => a.to + turn > b.from && a.from + turn < b.to);

/** The largest radius at which the arc stays in view for as long as it is expected to be there. */
function farthest(piece: Piece, { layout, dayMinutes, now, crowd }: LaneRequest): number {
  let limit = Number.POSITIVE_INFINITY;
  for (let minute = piece.from; minute <= hours(piece).to; minute += 12) {
    limit = Math.min(limit, reach(layout, (minute / dayMinutes) * TAU));
  }
  // Then it has to be in view where its star is, and where that goes when it ships.
  const ends = [piece.journey.at(now), piece.journey.goal];
  const seen = Math.min(...ends.map((minute) => reach(layout, (minute / dayMinutes) * TAU)));
  if (piece.end === null) limit = mix(limit, seen, crowd);
  return Math.max(limit, Math.min(layout.lastLane, layout.firstLane + 60));
}

export interface Living {
  id: string;
  radius: number;
  /** Where its star is, and where it will be once it ships. */
  angle: number;
  goal: number;
}

/**
 * Keeps the arcs of work in flight apart and their stars inside the view, moving each as little as
 * possible. `angle` is now. Changes `living` in place and returns the gap they got.
 */
export function keepApart(living: Living[], layout: Layout, angle: number): number {
  const clock = 27 + 13 * Math.abs(Math.sin(angle)); // room for the time at the hub's rim
  const inner = layout.hub > 0 ? layout.hub + clock : layout.firstLane;
  const outer = ({ angle: at, goal }: Living) =>
    Math.max(inner + 40, Math.min(reach(layout, at), reach(layout, goal)));
  const nearest = Math.min(...living.map(outer), layout.far);
  const room = (nearest - inner) / Math.max(1, living.length - 1);
  const gap = Math.min(layout.laneGap * 0.93, room);
  living.sort((a, b) => a.radius - b.radius);
  let limit = inner;
  for (const one of living) {
    one.radius = Math.max(one.radius, limit);
    limit = one.radius + gap;
  }
  limit = layout.far;
  for (const one of [...living].reverse()) {
    one.radius = Math.min(one.radius, limit, outer(one));
    limit = one.radius - gap;
  }
  return gap;
}

/** How fine stars and lines must be drawn to stay separate at that gap: 1 normal, 0.4 finest. */
export const fineness = (gap: number, layout: Layout) =>
  clamp(gap / (layout.shape === "wide" ? 11 : 7), 0.4, 1);
