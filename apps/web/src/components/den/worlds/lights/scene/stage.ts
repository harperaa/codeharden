import type { InstancedBufferAttribute } from "three";
import type { DenWork } from "../../../model/engine";
import { pieceGeometry } from "../gl/piece-geometry";
import type { Solid } from "../gl/renderer";
import type { HallContext } from "./context";
import { Forge } from "./forge";
import { clamp, ease, mix, type Vec3 } from "./math";
import { inOrder, isHidden, Memory, slotFor } from "./places";
import { HALL, MAX_PIECES } from "./plan";
import { cutOf, isStation, placesOf, stationOf, type Zone } from "./stations";
import type { Run } from "./timeline";

/** What waits for you is turned a little towards you. */
const TOWARDS_YOU = -0.24;
const FRONT_PLACES = 3;
const STANDS_BEFORE_YOU: ReadonlySet<Zone> = new Set(["front", "poured"]);

/** One piece of work, standing or rolling. */
export interface Piece {
  work: DenWork;
  zone: Zone;
  slot: number;
  /** The track it came on, kept while it can be. */
  track: number | null;
  x: number;
  y: number;
  z: number;
  turn: number;
  cut: readonly [outside: number, inside: number];
  /** 1 when just poured, 0 when it is cold steel. */
  heat: number;
  /** Not to be seen yet: its words are still on their way. */
  hidden: boolean;
  /** Its carriage is empty: the block is still being built on it. */
  bare: boolean;
  pouring: boolean;
  journey: Run | null;
}

interface Way {
  arrived?: () => void;
  /** It has to leave the place where it was poured. */
  makingWay?: boolean;
  /** Where exactly it goes; without this, wherever its work belongs. */
  to?: { zone: Zone; slot?: number };
}

/** What rolling looks and sounds like is somebody else's business. */
export type OnJourney = (piece: Piece, seconds: number, direction: 1 | -1) => void;

/** The pieces of work on the line: where each is, and how it gets to where it has to be. */
export class Stage {
  readonly pieces = new Map<string, Piece>();
  readonly forge: Forge;
  onJourney: OnJourney = () => {};
  /** A piece has come to where it belongs, for now. */
  onArrived: (piece: Piece) => void = () => {};
  /** Something solid moved since the last picture. */
  solidsMoved = true;
  private changed = true;
  /** Only how hot one is changed: nothing moved, so every shadow is as it was. */
  private glows = false;
  private readonly memory = new Memory();
  private readonly geometry = pieceGeometry(MAX_PIECES);
  private readonly solid: Solid;

  constructor(private readonly hall: HallContext) {
    this.solid = hall.renderer.add(this.geometry, "piece");
    this.forge = new Forge(hall, () => {
      this.solidsMoved = true;
    });
  }

  get(id: string): Piece | undefined {
    return this.pieces.get(id);
  }

  /**
   * Puts everything where it is now, without moving anything. What stood in the hall before stands
   * where it did, and is cut as far as it was.
   */
  reset(works: readonly DenWork[], askedAbout: string | null): void {
    for (const piece of this.pieces.values()) {
      this.hall.timeline.stop(piece.journey);
      this.memory.keep(piece);
    }
    this.pieces.clear();
    for (const work of inOrder(works.filter(isOnTheLine), this.memory, askedAbout)) this.put(work);
    for (const piece of this.outOfSight()) this.stand(piece);
    this.touch();
    this.forge.follow(this.pieces.values(), true);
  }

  /** Puts a piece into the hall: where it stood before, if it still belongs there. */
  put(work: DenWork, zone?: Zone): Piece {
    const kept = this.memory.get(work.id);
    const cut = cutOf(work);
    const again = stationOf(work) === "queue";
    const piece: Piece = {
      work,
      zone: zone ?? this.zoneFor(work, kept?.zone),
      slot: -1,
      track: kept?.track ?? null,
      x: 0,
      y: 0,
      z: 0,
      turn: 0,
      cut: kept && !again ? further(cut, kept.cut) : cut,
      heat: 0,
      hidden: false,
      bare: false,
      pouring: false,
      journey: null,
    };
    piece.hidden = piece.zone === "behind";
    this.pieces.set(work.id, piece);
    this.stand(piece, kept?.zone === piece.zone ? kept.slot : undefined);
    return piece;
  }

  /** At once in its place: in `slot` if that is free, else in one that is. */
  private stand(piece: Piece, slot?: number): void {
    const { layout } = this.hall;
    const isFree = (wanted: number) =>
      placesOf(piece.zone, layout)[wanted] !== undefined &&
      ![...this.pieces.values()].some(
        (p) => p !== piece && p.zone === piece.zone && p.slot === wanted,
      );
    this.take(
      piece,
      slot !== undefined && isFree(slot) ? slot : slotFor(piece, this.pieces.values(), layout),
    );
    const [x, , z] = this.placeOf(piece);
    piece.x = x;
    piece.z = z;
    piece.turn = turnOf(piece);
    this.touch();
  }

  private take(piece: Piece, slot: number): void {
    piece.slot = slot;
    if (isStation(piece.zone)) piece.track = this.placeOf(piece)[0];
  }
  private placeOf(piece: Piece): Vec3 {
    const { x, z } = piece;
    return placesOf(piece.zone, this.hall.layout)[piece.slot] ?? [x, 0, z];
  }

  /** The screen has another shape: what stands at its front stands elsewhere in it. */
  settle(): void {
    for (const piece of this.pieces.values()) {
      if (piece.journey || piece.pouring) continue;
      const [x, , z] = this.placeOf(piece);
      piece.x = x;
      piece.z = z;
      piece.turn = turnOf(piece);
    }
    this.touch();
  }

  /** Follows the engine's state where no event said so; normally there is nothing to do. */
  reconcile(works: readonly DenWork[]): void {
    const live = new Set<string>();
    for (const work of works) {
      if (!isOnTheLine(work)) continue;
      live.add(work.id);
      const piece = this.pieces.get(work.id);
      if (piece) piece.work = work;
      else this.put(work);
    }
    for (const [id, piece] of this.pieces)
      if (!live.has(id) && piece.zone !== "leaving") this.remove(id);
  }

  /** So far behind you that nothing there is in the picture. */
  get behind(): number {
    return placesOf("behind", this.hall.layout)[0]?.[2] ?? 0;
  }

  /** New work rolls in out of the dark behind you, already solid, to where it will wait. */
  rollIn(piece: Piece): void {
    const [x, , z] = placesOf("behind", this.hall.layout)[0] ?? [0, 0, 0];
    if (piece.hidden || this.hall.reduced) return;
    piece.x = x;
    piece.z = z;
    this.send(piece);
  }

  /** A place for work that is about to be built of your words. Whatever stood there moves on. */
  putForWords(work: DenWork): Piece {
    const crowded = this.countIn("front", work.id) > 0;
    const zone = crowded && this.zoneFor(work) === "queue" ? "queue" : "poured";
    return this.put(work, zone);
  }

  makeWay(forPiece: Piece): void {
    if (forPiece.zone !== "poured") return;
    for (const piece of this.pieces.values())
      if (piece.zone === "poured" && !piece.pouring) this.send(piece, { makingWay: true });
    this.clearTheView();
  }

  /** The station it belongs to, or in front of you while it needs you and there is room. */
  private zoneFor(work: DenWork, before?: Zone): Zone {
    if (work.need && this.countIn("front", work.id) < FRONT_PLACES) return "front";
    const station = stationOf(work);
    if (station !== "queue") return station;
    const isClear = !this.countIn("poured", work.id) && !this.countIn("front", work.id);
    if (before === "poured" && isClear) return "poured";
    const waiting = this.countIn("queue", work.id);
    return waiting < placesOf("queue", this.hall.layout).length ? "queue" : "behind";
  }

  private countIn(zone: Zone, except: string): number {
    let n = 0;
    for (const p of this.pieces.values()) if (p.zone === zone && p.work.id !== except) n++;
    return n;
  }

  /** What stands right beside the conversation, or is on its way there. */
  get first(): Piece | undefined {
    return [...this.pieces.values()].find((p) => p.zone === "front" && p.slot === 0);
  }

  hasRoomInFrontFor({ work }: Piece): boolean {
    return this.countIn("front", work.id) < FRONT_PLACES;
  }

  /** Rolls a piece to where its work is now. Returns how long that takes, in seconds. */
  send(piece: Piece, { arrived, makingWay = false, to }: Way = {}): number {
    const { timeline, reduced, layout } = this.hall;
    const stays = piece.zone === "poured" && !makingWay;
    const wasHidden = piece.hidden;
    piece.zone = to?.zone ?? this.zoneFor(piece.work, stays ? "poured" : undefined);
    this.take(piece, to?.slot ?? slotFor(piece, this.pieces.values(), layout));
    const from = { x: piece.x, z: piece.z, turn: piece.turn, cut: piece.cut };
    const turn = turnOf(piece);
    // What was cut off stays off, except where the work starts over: that is a raw block again.
    const again = stationOf(piece.work) === "queue";
    const cut = again ? cutOf(piece.work) : further(cutOf(piece.work), from.cut);
    const [toX, , toZ] = this.placeOf(piece);
    const metres = Math.hypot(toX - from.x, toZ - from.z);
    const comingBack = toZ > from.z;
    const roll = (k: number) => {
      const e = ease(k);
      // The screen may get another shape meanwhile, and the place with it.
      const [x, , z] = this.placeOf(piece);
      piece.z = mix(from.z, z, e);
      // Out: onto its track first, then away. Back: along its track, then over to you.
      piece.x = mix(from.x, x, ease(clamp(k * 1.25 - (comingBack ? 0.25 : 0))));
      piece.turn = mix(from.turn, turn, e);
      piece.cut = [mix(from.cut[0], cut[0], e), mix(from.cut[1], cut[1], e)];
      this.touch();
    };
    timeline.stop(piece.journey);
    piece.journey = null;
    piece.hidden = piece.zone === "behind" && (wasHidden || reduced);
    const end = () => {
      piece.journey = null;
      piece.hidden = piece.zone === "behind";
      arrived?.();
      this.onArrived(piece);
    };
    const seconds = reduced || piece.hidden ? 0 : 1.5 + metres / 38;
    if (seconds === 0) {
      roll(1);
      end();
    } else {
      if (metres > 0.5) this.onJourney(piece, seconds, comingBack ? 1 : -1);
      piece.journey = timeline.run(seconds, roll, { smooth: true, end });
    }
    this.forge.follow(this.pieces.values());
    this.fillQueue();
    this.clearTheView();
    return seconds;
  }

  /** There is room in sight again for one that stood behind you. */
  private fillQueue(): void {
    const room = placesOf("queue", this.hall.layout).length - this.countIn("queue", "");
    if (room <= 0) return;
    const waiting = [...this.pieces.values()].filter(
      (p) => p.zone === "behind" && stationOf(p.work) === "queue",
    );
    waiting.sort((a, b) => a.work.createdAt - b.work.createdAt);
    for (const piece of waiting.slice(0, room))
      if (piece.zone === "behind") this.send(piece, { to: { zone: "queue" } });
  }

  /** What an agent works on rolls out from behind whatever has come to stand in front of you. */
  private clearTheView(): void {
    for (const piece of [...this.pieces.values()])
      if (piece.zone === "poured" && !piece.pouring && this.first) this.send(piece);
    for (const piece of this.outOfSight()) this.send(piece);
  }
  /** Work of an agent behind what stands before you, that could be seen elsewhere in its station. */
  private *outOfSight(): Generator<Piece> {
    const { layout } = this.hall;
    for (const piece of [...this.pieces.values()]) {
      if (piece.work.state !== "working" || !isStation(piece.zone)) continue;
      const near = [...this.pieces.values()].filter(({ zone }) => STANDS_BEFORE_YOU.has(zone));
      if (!isHidden(this.placeOf(piece), near, layout)) continue;
      const better = slotFor(piece, this.pieces.values(), layout);
      if (!isHidden(placesOf(piece.zone, layout)[better], near, layout)) yield piece;
    }
  }

  /** Out through the door, finished. */
  leave(piece: Piece, delay: number): void {
    const { timeline, reduced } = this.hall;
    const gone = () => this.remove(piece.work.id);
    timeline.stop(piece.journey);
    piece.zone = "leaving";
    piece.slot = -1;
    piece.cut = [1, 1];
    this.forge.follow(this.pieces.values());
    if (reduced) {
      gone();
      return;
    }
    const { x, z } = piece;
    const roll = (k: number) => {
      piece.z = mix(z, -262, k * k * (1.6 - 0.6 * k));
      piece.x = mix(x, HALL.centre, clamp(k * 3));
      this.touch();
    };
    piece.journey = timeline.run(2.5, roll, { delay, smooth: true, end: gone });
  }

  remove(id: string): void {
    const piece = this.pieces.get(id);
    if (!piece) return;
    this.hall.timeline.stop(piece.journey);
    this.memory.keep(piece);
    this.pieces.delete(id);
    this.forge.follow(this.pieces.values());
    this.touch();
  }

  /** One tool call takes some metal off. */
  shave(piece: Piece, weight: number): void {
    const [outside, inside] = piece.cut;
    if (piece.zone === "build") piece.cut = [outside + (0.95 - outside) * 0.24 * weight, inside];
    else if (piece.zone === "review")
      piece.cut = [outside + (1 - outside) * 0.3, inside + (0.96 - inside) * 0.26 * weight];
    else return;
    this.touch();
  }

  touch(): void {
    this.changed = true;
  }
  /** A block that stands cools. */
  cooled(): void {
    this.glows = true;
  }

  /** Hands the pieces to the graphics card if any changed. Returns whether one moved. */
  flush(): boolean {
    const { changed } = this;
    if (!changed && !this.glows) return false;
    this.changed = false;
    this.glows = false;
    const place = this.geometry.getAttribute("aPlace") as InstancedBufferAttribute;
    const form = this.geometry.getAttribute("aForm") as InstancedBufferAttribute;
    let n = 0;
    for (const piece of this.pieces.values()) {
      if (piece.hidden || n === MAX_PIECES) continue;
      place.setXYZW(n, piece.x, piece.y, piece.z, piece.turn);
      const [outside, inside] = piece.cut;
      // Below 0: only the carriage (`piecePlace` in shaders/surface.ts).
      form.setXYZW(n, piece.bare ? -1 : outside, inside, piece.heat, piece.work.seed);
      n++;
    }
    this.geometry.instanceCount = n;
    place.needsUpdate = true;
    form.needsUpdate = true;
    this.solid.moved();
    if (changed) this.solidsMoved = true;
    return changed;
  }
}

export function isOnTheLine(work: DenWork): boolean {
  return work.state !== "done" && work.state !== "dropped" && work.step !== "ignored";
}

const further = ([outside, inside]: Piece["cut"], [a, b]: Piece["cut"]): Piece["cut"] => [
  Math.max(outside, a),
  Math.max(inside, b),
];

function turnOf(piece: Piece): number {
  if (piece.zone === "front" || piece.zone === "poured") return TOWARDS_YOU;
  return (piece.work.seed - 0.5) * 0.34;
}
