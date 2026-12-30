import type { DenWork } from "../../../model/engine";
import type { Layout } from "./layout";
import type { Vec3 } from "./math";
import { PIECE } from "./plan";
import type { Piece } from "./stage";
import { isStation, placesOf, type Zone } from "./stations";

/** Work of other factories is remembered as well, so there is a limit to it. */
const MOST_KEPT = 200;
/** With more than this of it behind something nearer, a piece can't be told to be there. */
const HIDDEN_FROM = 0.55;

type Kept = Pick<Piece, "zone" | "slot" | "track" | "cut">;

/**
 * Where each piece of work stood and how far it was cut, for when it is shown again: after the
 * page was hidden, or another factory was looked at, it is found where it was left.
 */
export class Memory {
  private readonly kept = new Map<string, Kept>();

  get(id: string): Kept | undefined {
    return this.kept.get(id);
  }

  keep({ work, zone, slot, track, cut }: Piece): void {
    this.kept.delete(work.id);
    if (isOver(work) || zone === "leaving") return;
    this.kept.set(work.id, { zone, slot, track, cut });
    for (const oldest of this.kept.keys()) {
      if (this.kept.size <= MOST_KEPT) break;
      this.kept.delete(oldest);
    }
  }
}
const isOver = ({ state }: DenWork) => state === "done" || state === "dropped";

/**
 * Which of its places a zone gives to a piece: a free one, where it can be seen and hides nothing
 * else if there is any, and on its own track if that is one of them.
 */
export function slotFor(piece: Piece, pieces: Iterable<Piece>, layout: Layout): number {
  const others = [...pieces].filter((p) => p !== piece);
  const taken = new Set(others.filter((p) => p.zone === piece.zone).map((p) => p.slot));
  const places = placesOf(piece.zone, layout);
  const free = [...places.entries()].filter(([i]) => !taken.has(i));
  if (!isStation(piece.zone)) return free[0]?.[0] ?? overflow(piece, places);
  const costs = free.map(([, at]) => costOf(at, others, layout));
  const least = Math.min(...costs);
  const best = free.filter((_, i) => costs[i] === least);
  const [slot] = best.find(([, at]) => at[0] === piece.track) ?? best[0] ?? [];
  return slot ?? overflow(piece, places);
}
const overflow = ({ work }: Piece, places: readonly Vec3[]) =>
  Math.floor(work.seed * places.length);

/** Worst is a place that can't be seen, then one that takes something else out of sight. */
function costOf(place: Vec3, others: Piece[], layout: Layout): number {
  if (isHidden(place, others, layout)) return 2;
  const hides = others.some((p) => {
    const at = placesOf(p.zone, layout)[p.slot];
    return p.zone !== "behind" && at !== undefined && isBehind(at, place, layout);
  });
  return hides ? 1 : 0;
}

/** Whether something that stands nearer to you, or will, is in front of this place. */
export function isHidden(place: Vec3 | undefined, others: Piece[], layout: Layout): boolean {
  if (!place) return false;
  return others.some((p) => {
    const at = placesOf(p.zone, layout)[p.slot];
    return p.zone !== "behind" && at !== undefined && isBehind(place, at, layout);
  });
}
/** Whether most of a piece at `place` is behind one at `near`. */
function isBehind(place: Vec3, near: Vec3, layout: Layout): boolean {
  if (near[2] <= place[2]) return false;
  const own = spanOf(place, layout);
  const its = spanOf(near, layout);
  const shared = Math.min(own.to, its.to) - Math.max(own.from, its.from);
  return shared > HIDDEN_FROM * (own.to - own.from);
}
/** What a piece takes up of what you see, across. */
function spanOf([x, , z]: Vec3, { view }: Layout): { from: number; to: number } {
  const metres = view.z - z;
  const half = PIECE.width / 2;
  return { from: (x - view.x - half) / metres, to: (x - view.x + half) / metres };
}

/** The order in which pieces take their places again: the one asked about, then who had one. */
export function inOrder(
  works: readonly DenWork[],
  memory: Memory,
  askedAbout: string | null,
): DenWork[] {
  const RANK: Partial<Record<Zone, number>> = { front: 1, poured: 2, behind: 5 };
  const rank = ({ id }: DenWork) => {
    if (id === askedAbout) return 0;
    const kept = memory.get(id);
    return kept ? (RANK[kept.zone] ?? 3) : 4;
  };
  return [...works].sort((a, b) => rank(a) - rank(b));
}
