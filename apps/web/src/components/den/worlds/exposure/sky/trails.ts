import type { PipelineStep } from "@codeden/contracts";
import type { BackgroundStar } from "./backdrop";
import { FOREVER } from "./day";
import { ArcKind } from "./palette";
import type { Piece, Stay } from "./pieces";

/** Numbers per stretch of an arc: three vec4 attributes (see `gl/trail-shader.ts`). */
export const TRAIL_FLOATS = 12;

/** How a stretch begins or ends, which is what the line shows of what happened there. */
const Edge = { joined: 0, open: 1, knocked: 2, broken: 3 } as const;
type Edge = (typeof Edge)[keyof typeof Edge];

const KIND_OF_STEP: Partial<Record<PipelineStep, ArcKind>> = {
  analyze: ArcKind.planning,
  reproduce: ArcKind.planning,
  implement: ArcKind.building,
  review: ArcKind.reviewing,
  merge: ArcKind.checking,
};
const BRIGHTNESS: Partial<Record<ArcKind, number>> = {
  [ArcKind.waiting]: 0.5,
  [ArcKind.planning]: 0.72,
  [ArcKind.building]: 1.05,
  [ArcKind.reviewing]: 0.8,
  [ArcKind.checking]: 0.7,
  [ArcKind.needs]: 0.85,
};
const ORDER: PipelineStep[] = ["queued", "analyze", "reproduce", "implement", "review", "merge"];

/** A time the shutter was closed, in minutes of the day. */
export type Closed = [from: number, to: number];

/**
 * When the factory stood still today: the work that was held says so, and so do the stops seen
 * since this page opened. Nothing is exposed then, so every trail in the sky has the same gap.
 */
export function closedHours(pieces: Piece[], seen: Closed[]): Closed[] {
  const held = pieces.flatMap((piece) =>
    piece.trail
      .filter((stay) => stay.state === "halted" && !stay.worked)
      .map((stay): Closed => [stay.from, stay.to ?? FOREVER]),
  );
  const merged: Closed[] = [];
  for (const [from, to] of [...held, ...seen].sort((a, b) => a[0] - b[0])) {
    const last = merged.at(-1);
    if (last && from <= last[1] + 0.5) last[1] = Math.max(last[1], to);
    else merged.push([from, to]);
  }
  return merged;
}

export interface TrailSource {
  pieces: Piece[];
  /** The row of each piece in the shader's table of looks. */
  slots: ReadonlyMap<string, number>;
  stars: BackgroundStar[];
  closed: Closed[];
}

/** Writes every stretch of every arc into `data` and returns how many there are. */
export function writeTrails(data: Float32Array, source: TrailSource): number {
  let count = 0;
  const put = (values: number[]) => {
    if ((count + 1) * TRAIL_FLOATS > data.length) return;
    data.set(values, count * TRAIL_FLOATS);
    count++;
  };
  // Today's work first: if there is ever too much, background stars are what goes missing.
  for (const piece of source.pieces) {
    const slot = source.slots.get(piece.id);
    if (slot !== undefined) writePiece(piece, slot, put);
  }
  for (const [from, to] of openHours(source.closed)) {
    for (const star of source.stars) {
      const { radius, seed, angle, gain } = star;
      const place = [from, to, radius, -1, ArcKind.background, seed, angle, gain];
      put([...place, Edge.open, Edge.open, star.faint ? 1 : 0, star.warmth]);
    }
  }
  return count;
}

function openHours(closed: Closed[]): Closed[] {
  const open: Closed[] = [];
  let at = 0;
  for (const [from, to] of closed) {
    open.push([at, from]);
    at = to;
  }
  if (at < FOREVER) open.push([at, FOREVER]);
  return open;
}

function writePiece(piece: Piece, slot: number, put: (values: number[]) => void): void {
  const { trail, seed, work, journey } = piece;
  const strength = work.state === "dropped" ? 0.5 : 1;
  const stretch = (stay: [number, number], kind: ArcKind, gain: number, edges: [Edge, Edge]) =>
    put([...stay, 0, slot, kind, seed, 0, gain, ...edges, 0, 0]);
  let drawing = false;
  trail.forEach((stay, i) => {
    const { from, to } = journey.stretches[i] ?? stay;
    if (!stay.worked && (stay.state === "halted" || stay.state === "failed")) {
      const breaking = stay.state === "failed" && stay.to === null;
      if (breaking) stretch([from, from], ArcKind.broken, 1, [Edge.open, Edge.open]);
      drawing = false;
      return;
    }
    // It stood still all that time, and left no line.
    if (to !== null && to - from < 0.05) return;
    const kind = kindOf(stay);
    const start = !drawing
      ? Edge.open
      : isStepBack(trail[i - 1], stay)
        ? Edge.knocked
        : Edge.joined;
    const gain = (BRIGHTNESS[kind] ?? 0.7) * strength;
    const end = stay.state === "failed" ? Edge.broken : edgeBefore(stay, trail[i + 1]);
    stretch([from, to ?? FOREVER], kind, gain, [start, end]);
    drawing = true;
  });
  if (work.state === "done" && piece.end !== null) {
    const place = journey.at(piece.end);
    stretch([place, place], ArcKind.shippedStar, 1, [Edge.open, Edge.open]);
  }
}

function kindOf(stay: Stay): ArcKind {
  // Only what waits on you now is amber; once answered it is one more wait among the others.
  if (stay.state === "needs") return stay.to === null ? ArcKind.needs : ArcKind.waiting;
  if (stay.state === "waiting") return ArcKind.waiting;
  return KIND_OF_STEP[stay.step] ?? ArcKind.waiting;
}

/** Sent back by review: a step that comes earlier than the one before it. */
const isStepBack = (before: Stay | undefined, stay: Stay) =>
  before !== undefined && ORDER.indexOf(stay.step) < ORDER.indexOf(before.step);

function edgeBefore(stay: Stay, next: Stay | undefined): Edge {
  if (!next) return Edge.open;
  if (next.state === "failed") return Edge.broken;
  return next.state === "halted" || isStepBack(stay, next) ? Edge.open : Edge.joined;
}
