import type { WorkState } from "../../../model/engine";
import { LightList, type LightLook } from "./lights";
import { clamp, mix, type Point } from "./math";
import type { Light, Palette } from "./palette";
import { isOver, type Piece } from "./pieces";
import type { Scout } from "./scout";
import type { ArcLook, SkyState } from "./sky-state";
import { groundAt } from "./skyline";
import { drawSwarm, type Swarm } from "./swarm";

/** Numbers per slot in the shader's table of looks: two rows of four. */
const LOOK_FLOATS = 8;
const LONG_AGO = 1e9;

interface HeadLook extends Required<Pick<LightLook, "size" | "halo" | "reach">> {
  color: Light;
  strength: number;
}

/** Collects the lights of one picture: heads of arcs, sentences in flight, windows, dust. */
export class Picture {
  readonly sky = new LightList();
  /** In front of the ground: what comes down to you, and windows. */
  readonly front = new LightList();
  looks = new Float32Array(LOOK_FLOATS * 256);
  swarms: Swarm[] = [];

  constructor(
    private readonly state: SkyState,
    private readonly scout: Scout,
  ) {}

  /** Returns whether something in it moves by itself, so the next frame is needed. */
  compose(now: number, palette: Palette, reduced: boolean): boolean {
    this.sky.clear();
    this.front.clear();
    let moving = false;
    for (const piece of this.state.pieces) {
      moving = this.drawHead(piece, now, palette) || moving;
    }
    moving = this.drawSwarms(now, palette) || moving;
    const { layout } = this.state;
    moving = this.scout.draw(layout, this.sky, now, palette.silver, reduced) || moving;
    this.drawGround(palette);
    this.writeLooks();
    return moving;
  }

  // ---- the heads of the arcs -----------------------------------------------------------------

  private drawHead(piece: Piece, now: number, palette: Palette): boolean {
    const { state } = this;
    const { view, layout } = state;
    const look = state.looks.get(piece.id);
    if (!look || piece.from > view.now) return false;
    // In the opening an arc shows the state it had at that minute.
    const then = state.opening
      ? piece.trail.find((stay) => stay.from <= view.now && (stay.to ?? LONG_AGO) > view.now)
      : undefined;
    const arriving = !state.opening && piece.work.state === "done" && state.isArriving(piece);
    if (isOver(piece.work) && !arriving && !(then && view.now < (piece.end ?? 0))) return false;
    const shown = then ? then.state : state.shownState(piece);
    const place = then ? state.skyPlace(piece) : state.placeOf(piece);
    const down = then ? 0 : look.down;
    const away = !then && (down > 0 || look.flight < 1);

    const head = arriving
      ? { ...headOf("working", 0, palette), color: palette.shipped }
      : headOf(shown, down, palette);
    const twinkling = twinkle(look, head, piece.seed, now);
    if (down > 0 && state.asking !== null && state.asking !== piece.id) {
      // Several questions wait: the one on screen is the brightest.
      head.size *= mix(1, 0.72, down);
      head.strength *= mix(1, 0.6, down);
      head.reach *= mix(1, 0.7, down);
    }
    if (down === 0) {
      head.size *= view.fine;
      head.halo *= view.fine ** 2;
    }
    head.strength *= look.born * mix(look.dim, 1, down) * (1 + (look.boost - 1) * 0.6);
    if (head.strength <= 0.01) return twinkling;

    const scale = layout.hub > 0 ? layout.line : 0.85;
    const list = away ? this.front : this.sky;
    this.drawTail(look, away && down < 1 ? place : null, { head, scale, list });
    if (down > 0.02) this.drawThread(piece, head.color, down);
    list.point(place, head.color, head.strength, {
      size: head.size * scale,
      halo: head.halo,
      reach: head.reach * scale,
    });
    return twinkling || look.tail.length > 0;
  }

  /** The short trail of a star that travels by itself; it runs out once the star has arrived. */
  private drawTail(
    look: ArcLook,
    place: Point | null,
    { head, scale, list }: { head: HeadLook; scale: number; list: LightList },
  ): void {
    const { tail } = look;
    if (place) {
      tail.push(place);
      if (tail.length > 14) tail.shift();
    } else {
      tail.splice(0, 2);
    }
    for (let i = 1; i < tail.length; i++) {
      const from = tail[i - 1];
      const to = tail[i];
      const u = i / tail.length;
      const size = 0.75 * scale * (0.4 + 0.6 * u);
      if (from && to) list.streak(from, to, head.color, 0.75 * u, { size });
    }
  }

  /** The star that came down hangs on a hairline from its own place in the sky. */
  private drawThread(piece: Piece, color: Light, down: number): void {
    const from = this.state.skyPlace(piece);
    const to = this.state.hangPlace(piece);
    const parts = 22;
    let last = from;
    for (let i = 1; i <= parts; i++) {
      const next = this.state.along(from, to, (i / parts) * down);
      this.front.streak(last, next, color, 0.05 + 0.13 * (i / parts) ** 2, { size: 0.5 });
      last = next;
    }
  }

  // ---- everything else -----------------------------------------------------------------------

  private drawSwarms(now: number, palette: Palette): boolean {
    const { state } = this;
    for (const swarm of [...this.swarms]) {
      const look = state.looks.get(swarm.workId);
      const piece = state.piece(swarm.workId);
      const target = {
        layout: state.layout,
        radius: look?.radius ?? state.layout.firstLane,
        angle: state.angle(piece ? state.headMinute(piece) : state.view.now),
        color: palette.words,
      };
      const arrived = drawSwarm(swarm, target, now, { sky: this.sky, front: this.front });
      if (look) look.born = arrived;
      if (arrived < 1) continue;
      this.swarms.splice(this.swarms.indexOf(swarm), 1);
      swarm.arrived();
    }
    return this.swarms.length > 0;
  }

  private drawGround(palette: Palette): void {
    const { state } = this;
    const { layout, view } = state;
    if (view.light > 0) {
      for (const speck of state.specks) {
        const { x0, y0, x1, y1, density, size } = speck;
        this.sky.streak([x0, y0], [x1, y1], [1, 1, 1], density, { size });
      }
    }
    for (const home of state.homes) {
      const strength = home.brightness * state.lightOf(home) * (view.print > 0 ? 0.6 : 1);
      if (strength <= 0) continue;
      const look = { size: home.size, halo: 0.09, reach: 4 };
      this.front.point([home.x, home.y], palette.village, strength, look);
    }
    if (view.window <= 0.01) return;
    const scale = layout.hut;
    const y = groundAt(layout.ridge, layout.poleX) - 5.2 * scale;
    const left: Point = [layout.poleX - 4.4 * scale, y];
    const right: Point = [layout.poleX - 2.2 * scale, y];
    const look = { size: 1.25 * scale, halo: 0.15, reach: 7 * scale };
    this.front.streak(left, right, palette.window, view.window * 1.6, look);
  }

  /** What the shader needs to know about each arc; see `gl/trail-shader.ts`. */
  private writeLooks(): void {
    const { state } = this;
    while (state.looks.size * LOOK_FLOATS > this.looks.length) {
      this.looks = new Float32Array(this.looks.length * 2);
    }
    const secondRow = this.looks.length / 2;
    for (const piece of state.pieces) {
      const look = state.looks.get(piece.id);
      if (!look) continue;
      // In the opening each arc cools once its own hour has passed, and flashes as it ships.
      const ends = state.opening && piece.end !== null;
      const age = ends ? state.view.now - (piece.end ?? 0) : LONG_AGO;
      const at = look.slot * 4;
      this.looks[at] = look.dim;
      this.looks[at + 1] = age < 0 ? 0 : Math.min(look.cooled, age / 42);
      this.looks[at + 2] = look.pulse;
      this.looks[at + 3] = age < 0 ? 1 : Math.max(look.boost, 1 + 3 * Math.exp(-age / 14));
      this.looks[secondRow + at] = look.radius ?? state.layout.firstLane;
      // In the opening, an arc whose hour hasn't come yet isn't there at all.
      const isThere = piece.from <= state.view.now || !state.opening;
      this.looks[secondRow + at + 1] = isThere ? state.headMinute(piece) : -1;
    }
  }
}

function headOf(state: WorkState, down: number, palette: Palette): HeadLook {
  switch (state) {
    case "working":
      return { color: palette.working, strength: 2.5, size: 1.5, halo: 0.13, reach: 5.5 };
    case "checking":
      return { color: palette.checking, strength: 1.7, size: 1.4, halo: 0.1, reach: 4.5 };
    case "needs":
    case "failed":
      return {
        color: state === "needs" ? palette.needs : palette.failed,
        strength: 3.4,
        size: mix(1.5, 2.35, down),
        halo: 0.12,
        reach: mix(5, 8.5, down),
      };
    case "halted":
      return { color: palette.waiting, strength: 0.4, size: 1.05, halo: 0, reach: 3.5 };
    default:
      return { color: palette.waiting, strength: 0.85, size: 1.05, halo: 0.08, reach: 3.5 };
  }
}

/** A tool call makes the star scintillate, by its weight, and then it is steady again. */
function twinkle(look: ArcLook, head: HeadLook, seed: number, now: number): boolean {
  if (!look.twinkle) return false;
  const { at, weight } = look.twinkle;
  const seconds = (now - at) / 1000;
  const strength = weight * Math.exp(-seconds / (0.16 + 0.24 * weight));
  if (strength < 0.025) {
    look.twinkle = null;
    return false;
  }
  const shimmer = Math.sin(seconds * 41 + seed * 20) * Math.sin(seconds * 27 + seed * 50);
  const flicker = clamp(0.6 + 0.4 * shimmer);
  head.strength *= 1 + strength * 2.4 * flicker;
  head.size *= 1 + strength * 0.42 * flicker;
  head.halo += strength * 0.15 * flicker;
  head.reach *= 1 + strength * 0.9;
  return true;
}
