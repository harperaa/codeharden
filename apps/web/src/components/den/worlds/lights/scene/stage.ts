import type { InstancedBufferAttribute } from "three";
import type { DenWork } from "../../../model/engine";
import { toolGeometry } from "../gl/hall-stations";
import { pieceGeometry } from "../gl/piece-geometry";
import type { Solid } from "../gl/renderer";
import type { HallContext } from "./context";
import { clamp, ease, mix } from "./math";
import { HALL, TOOLS_UP } from "./plan";
import { cutOf, placesOf, stationOf, type Zone } from "./stations";
import type { Run } from "./timeline";

/** More than this at once can't be told apart; the rest are only in the list of the work. */
const MAX_PIECES = 64;
/** What waits for you is turned a little towards you. */
const TOWARDS_YOU = -0.24;
const FRONT_PLACES = 3;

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
  cut: [outside: number, inside: number];
  /** 1 when just poured, 0 when it is cold steel. */
  heat: number;
  /** Not to be seen yet: its words are still on their way. */
  hidden: boolean;
  /** Its carriage is empty: the block is still being built on it. */
  bare: boolean;
  pouring: boolean;
  journey: Run | null;
}

interface Tool {
  solid: Solid;
  track: number;
  y: number;
  to: number;
}

/** What rolling looks and sounds like is somebody else's business. */
export type OnJourney = (piece: Piece, seconds: number, direction: 1 | -1) => void;

/** The pieces of work on the line: where each is, and how it gets to where it has to be. */
export class Stage {
  readonly pieces = new Map<string, Piece>();
  readonly tools: Tool[];
  onJourney: OnJourney = () => {};
  onToolMoves: (at: [number, number, number], seconds: number) => void = () => {};
  /** Something solid moved since the last picture. */
  solidsMoved = true;
  private changed = true;
  private readonly geometry = pieceGeometry(MAX_PIECES);
  private readonly solid: Solid;

  constructor(private readonly hall: HallContext) {
    this.solid = hall.renderer.add(this.geometry, "piece");
    const tool = toolGeometry();
    this.tools = HALL.tracks.map((track) => ({
      solid: hall.renderer.add(tool),
      track,
      y: TOOLS_UP,
      to: TOOLS_UP,
    }));
  }

  get(id: string): Piece | undefined {
    return this.pieces.get(id);
  }

  /** Puts everything where it is now, without moving anything. */
  reset(works: readonly DenWork[]): void {
    for (const piece of this.pieces.values()) this.hall.timeline.stop(piece.journey);
    this.pieces.clear();
    for (const work of works) if (isOnTheLine(work)) this.put(work);
    this.touch();
    this.moveTools(true);
  }

  put(work: DenWork, zone = this.zoneFor(work)): Piece {
    const piece: Piece = {
      work,
      zone,
      slot: -1,
      track: null,
      x: 0,
      y: 0,
      z: 0,
      turn: 0,
      cut: cutOf(work),
      heat: 0,
      hidden: zone === "behind",
      bare: false,
      pouring: false,
      journey: null,
    };
    const [x, , z] = this.placeFor(piece);
    piece.x = x;
    piece.z = z;
    piece.turn = turnOf(piece);
    this.pieces.set(work.id, piece);
    this.touch();
    return piece;
  }

  /** The screen has another shape: what stands at its front stands elsewhere in it. */
  settle(): void {
    for (const piece of this.pieces.values()) {
      if (piece.journey || piece.pouring) continue;
      const [x, , z] = placesOf(piece.zone, this.hall.layout)[piece.slot] ?? [piece.x, 0, piece.z];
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
      if (piece.zone === "poured" && !piece.pouring) this.send(piece, undefined, true);
  }

  /** The station it belongs to, or in front of you while it needs you and there is room. */
  private zoneFor(work: DenWork): Zone {
    if (work.need && this.countIn("front", work.id) < FRONT_PLACES) return "front";
    const station = stationOf(work);
    if (station !== "queue") return station;
    const waiting = this.countIn("queue", work.id);
    return waiting < placesOf("queue", this.hall.layout).length ? "queue" : "behind";
  }

  private countIn(zone: Zone, except: string): number {
    let n = 0;
    for (const p of this.pieces.values()) if (p.zone === zone && p.work.id !== except) n++;
    return n;
  }

  /** A free place in its zone: on its own track if it can stay there. */
  private placeFor(piece: Piece) {
    const places = placesOf(piece.zone, this.hall.layout);
    const taken = new Set<number>();
    for (const p of this.pieces.values())
      if (p !== piece && p.zone === piece.zone) taken.add(p.slot);
    const free = places.map((_, i) => i).filter((i) => !taken.has(i));
    const station = ["plan", "build", "review", "merge"].includes(piece.zone);
    const same = station ? free.find((i) => places[i]?.[0] === piece.track) : undefined;
    piece.slot = same ?? free[0] ?? Math.floor(piece.work.seed * places.length);
    const place = places[piece.slot] ?? places[0] ?? [0, 0, 0];
    if (station) piece.track = place[0];
    return place;
  }

  /** Whether the place right beside the conversation is free. */
  get firstPlaceFree(): boolean {
    for (const p of this.pieces.values()) if (p.zone === "front" && p.slot === 0) return false;
    return true;
  }

  /** Rolls a piece to where its work is now. Returns how long that takes, in seconds. */
  send(piece: Piece, arrived?: () => void, makingWay = false): number {
    const { timeline, reduced } = this.hall;
    const stays = piece.zone === "poured" && !makingWay;
    const wasHidden = piece.hidden;
    piece.zone = this.zoneFor(piece.work);
    if (stays && (piece.zone === "queue" || piece.zone === "behind")) piece.zone = "poured";
    const [toX, , toZ] = this.placeFor(piece);
    const from = { x: piece.x, z: piece.z, turn: piece.turn, cut: piece.cut };
    const turn = turnOf(piece);
    const [outside, inside] = cutOf(piece.work);
    // What was cut off stays off, except where the work starts over: that is a raw block again.
    const again = stationOf(piece.work) === "queue";
    const cut = again
      ? ([outside, inside] as const)
      : ([Math.max(outside, from.cut[0]), Math.max(inside, from.cut[1])] as const);
    const metres = Math.hypot(toX - from.x, toZ - from.z);
    const comingBack = toZ > from.z;
    const arrive = (k: number) => {
      const e = ease(k);
      piece.z = mix(from.z, toZ, e);
      // Out: onto its track first, then away. Back: along its track, then over to you.
      piece.x = mix(from.x, toX, ease(clamp(k * 1.25 - (comingBack ? 0.25 : 0))));
      piece.turn = mix(from.turn, turn, e);
      piece.cut = [mix(from.cut[0], cut[0], e), mix(from.cut[1], cut[1], e)];
      this.touch();
    };
    timeline.stop(piece.journey);
    piece.journey = null;
    piece.hidden = piece.zone === "behind" && (wasHidden || reduced);
    if (reduced || piece.hidden) {
      arrive(1);
      this.moveTools();
      arrived?.();
      return 0;
    }
    const seconds = 1.5 + metres / 38;
    if (metres > 0.5) this.onJourney(piece, seconds, comingBack ? 1 : -1);
    piece.journey = timeline.run(seconds, arrive, {
      smooth: true,
      end: () => {
        piece.journey = null;
        piece.hidden = piece.zone === "behind";
        arrived?.();
      },
    });
    this.moveTools();
    this.fillQueue();
    return seconds;
  }

  /** There is room in sight again for one that stood behind you. */
  private fillQueue(): void {
    const room = placesOf("queue", this.hall.layout).length - this.countIn("queue", "");
    const waiting = [...this.pieces.values()].filter((p) => p.zone === "behind");
    waiting.sort((a, b) => a.work.createdAt - b.work.createdAt);
    for (const piece of waiting.slice(0, Math.max(0, room))) this.send(piece);
  }

  /** Out through the door, finished. */
  leave(piece: Piece, delay: number): void {
    const { timeline, reduced } = this.hall;
    const gone = () => this.remove(piece.work.id);
    timeline.stop(piece.journey);
    piece.zone = "leaving";
    piece.slot = -1;
    piece.cut = [1, 1];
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
    this.pieces.delete(id);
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

  /** The forge's tools come down over work, and go up into the beam when the track is clear. */
  private moveTools(atOnce = false): void {
    const atForge = placesOf("build", this.hall.layout)[0]?.[2];
    for (const tool of this.tools) {
      const busy = [...this.pieces.values()].some(
        (p) => p.zone === "build" && p.slot < 3 && p.track === tool.track,
      );
      const to = busy ? 0 : TOOLS_UP;
      if (tool.to === to && !atOnce) continue;
      tool.to = to;
      const from = tool.y;
      const place = (y: number) => {
        tool.y = y;
        tool.solid.mesh.position.set(tool.track, y, HALL.build);
        tool.solid.moved();
        this.solidsMoved = true;
      };
      if (atOnce || this.hall.reduced) {
        place(to);
        continue;
      }
      const delay = busy ? 1.4 : 0;
      const seconds = 1.6;
      this.hall.timeline.run(seconds, (k) => place(mix(from, to, ease(k))), {
        delay,
        smooth: true,
      });
      this.hall.timeline.after(delay, () =>
        this.onToolMoves([tool.track, 14, atForge ?? HALL.build], seconds),
      );
    }
  }

  /** Hands the pieces to the graphics card if any changed. Returns whether one did. */
  flush(): boolean {
    if (!this.changed) return false;
    this.changed = false;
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
    this.solidsMoved = true;
    return true;
  }
}

export function isOnTheLine(work: DenWork): boolean {
  return work.state !== "done" && work.state !== "dropped" && work.step !== "ignored";
}

function turnOf(piece: Piece): number {
  if (piece.zone === "front" || piece.zone === "poured") return TOWARDS_YOU;
  return (piece.work.seed - 0.5) * 0.34;
}
