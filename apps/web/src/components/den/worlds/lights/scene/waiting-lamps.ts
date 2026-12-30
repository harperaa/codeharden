import type { Glow } from "../gl/glows";
import { lampGeometry } from "../gl/hall-stations";
import { LAMP_SHAPE, type Lamp } from "../gl/lamp";
import type { Solid } from "../gl/renderer";
import { AMBER, RED } from "./colours";
import type { HallContext } from "./context";
import { flicker, mix, type Vec3 } from "./math";
import { LAMP } from "./plan";
import type { Piece, Stage } from "./stage";
import type { Run } from "./timeline";

/** Out of sight, up in the roof. */
const RAISED = 12;
const SWING = { angle: 0.34, period: 2.5, fades: 1.75, seconds: 7.5 };
const FULL = 460;
/** How much light the others keep while the conversation asks about one of them. */
const NOT_ASKED = 0.3;

interface Hanging {
  solid: Solid;
  bulb: Glow;
  light: Lamp | null;
  /** The work it hangs over; null while it is up. */
  workId: string | null;
  /** How bright it burns by itself, and how much of that it may show. */
  level: number;
  share: number;
  shareTo: number;
  dimming: Run | null;
  raised: number;
  /** How far it swings now: across, and towards you. */
  across: number;
  towards: number;
  run: Run | null;
  failure: { light: Lamp | null; glow: Glow } | null;
}

/**
 * An amber lamp above each thing that waits for you. Each belongs to a place at the front and
 * hangs out of sight until something stands there.
 */
export class WaitingLamps {
  readonly hanging: Hanging[];
  /** The work the conversation asks about right now. */
  private asked: string | null = null;

  constructor(
    private readonly hall: HallContext,
    private readonly stage: Stage,
  ) {
    const geometry = lampGeometry();
    this.hanging = hall.layout.front.map((): Hanging => {
      const bulb = { at: [0, 0, 0] as Vec3, width: 1.5, height: 0.5, colour: AMBER, round: true };
      return {
        solid: hall.renderer.add(geometry),
        bulb: hall.renderer.glows.add(bulb),
        light: null,
        workId: null,
        level: 0,
        share: 1,
        shareTo: 1,
        dimming: null,
        raised: RAISED,
        across: 0,
        towards: 0,
        run: null,
        failure: null,
      };
    });
    this.place();
  }

  /** Hangs every lamp over its place, after the hall changed its shape. */
  place(): void {
    this.hanging.forEach((_, slot) => {
      this.pose(slot);
    });
  }

  private pose(slot: number): void {
    const lamp = this.hanging[slot];
    const spot = this.hall.layout.front[slot];
    if (!lamp || !spot) return;
    const { mesh } = lamp.solid;
    const pivot: Vec3 = [spot[0] + 0.2, LAMP.pivot + lamp.raised, spot[2] + 2.3];
    mesh.position.set(...pivot);
    mesh.rotation.set(lamp.towards, 0, lamp.across);
    lamp.solid.moved();
    this.stage.solidsMoved = true;
    const down: Vec3 = [
      Math.sin(lamp.across) * Math.cos(lamp.towards),
      -Math.cos(lamp.across) * Math.cos(lamp.towards),
      -Math.sin(lamp.towards),
    ];
    const drop = LAMP.drop + 0.42;
    lamp.bulb.at = [
      pivot[0] + down[0] * drop,
      pivot[1] + down[1] * drop,
      pivot[2] + down[2] * drop,
    ];
    if (!lamp.light) return;
    lamp.light.direction = down;
    this.hall.renderer.lamps.move(lamp.light, lamp.bulb.at);
  }

  /** One question at a time: the lamp over what it is about burns, and the others wait their turn. */
  attend(workId: string | null): void {
    this.asked = workId;
    this.share();
  }
  private share(atOnce = false): void {
    const isAnyAsked = this.hanging.some((lamp) => lamp.workId && lamp.workId === this.asked);
    for (const lamp of this.hanging) {
      if (!lamp.workId) continue;
      const to = isAnyAsked && lamp.workId !== this.asked ? NOT_ASKED : 1;
      if (lamp.shareTo === to) continue;
      lamp.shareTo = to;
      this.hall.timeline.stop(lamp.dimming);
      const from = lamp.share;
      const dim = (k: number) => {
        lamp.share = mix(from, to, k);
        if (lamp.light) this.burn(lamp, lamp.level);
      };
      if (atOnce || this.hall.reduced || !lamp.light) dim(1);
      else lamp.dimming = this.hall.timeline.run(0.7, dim);
    }
  }

  private burn(lamp: Hanging, level: number): void {
    const { lamps } = this.hall.renderer;
    lamp.level = level;
    lamp.bulb.power = level * mix(0.5, 1, lamp.share) * 26;
    if (level > 0)
      lamp.light ??= lamps.add({
        at: lamp.bulb.at,
        colour: AMBER,
        size: 0.5,
        shape: LAMP_SHAPE.cone,
        width: 0.5,
        haze: 0.17,
        bounce: 0.22,
        softness: 0.006,
      });
    if (lamp.light) lamp.light.power = FULL * level * lamp.share;
    if (level > 0) return;
    lamps.remove(lamp.light);
    lamp.light = null;
  }

  /** Comes on `delay` seconds from now over a piece at the front, swinging, and settles. */
  on(piece: Piece, delay: number, still = false): void {
    if (piece.zone !== "front") return;
    const { timeline, reduced, sound } = this.hall;
    const { slot } = piece;
    const lamp = this.hanging[slot];
    if (!lamp || lamp.workId === piece.work.id) return;
    timeline.stop(lamp.run);
    lamp.workId = piece.work.id;
    this.share(still);
    lamp.raised = 0;
    lamp.across = 0;
    lamp.towards = 0;
    this.pose(slot);
    if (still || reduced) {
      this.burn(lamp, 1);
      this.markFailure(lamp, piece);
      if (!still) {
        sound?.play("switch", { at: lamp.bulb.at, weight: 0.8 });
        sound?.play("asks", { at: lamp.bulb.at, delay: 0.3 });
      }
      return;
    }
    const seed = piece.work.seed * 50;
    const swing = (_: number, seconds: number) => {
      const size = Math.exp(-seconds / SWING.fades);
      const turn = (seconds * Math.PI * 2) / SWING.period;
      lamp.across = SWING.angle * size * Math.cos(turn);
      lamp.towards = 0.09 * size * Math.sin(turn + 0.6);
      const strikes = flicker(seconds * 26, seed) > 0.52 ? 0.85 : 0.05;
      this.burn(lamp, seconds < 0.42 ? strikes : 1);
      this.pose(slot);
    };
    lamp.run = timeline.run(SWING.seconds, swing, {
      delay,
      smooth: true,
      end: () => {
        lamp.run = null;
        lamp.across = 0;
        lamp.towards = 0;
        this.pose(slot);
      },
    });
    timeline.after(delay, () => {
      if (lamp.workId !== piece.work.id) return;
      this.markFailure(lamp, piece);
      const at = lamp.bulb.at;
      sound?.play("switch", { at, weight: 1 });
      sound?.play("asks", { at, delay: 0.45 });
      this.creak(at);
    });
  }

  /** The chain complains at the end of every swing, for as long as it still swings. */
  private creak(at: Vec3): void {
    for (let half = 1; half * (SWING.period / 2) < SWING.seconds * 0.8; half++) {
      const delay = (half * SWING.period) / 2;
      const weight = Math.exp(-delay / SWING.fades);
      this.hall.sound?.play("creak", { at, delay, weight, seconds: SWING.period / 2 });
    }
  }

  /** What failed keeps a small red lamp on it until you have answered. */
  private markFailure(lamp: Hanging, piece: Piece): void {
    if (piece.work.state !== "failed" || lamp.failure) return;
    const { lamps, glows } = this.hall.renderer;
    const spot = this.hall.layout.front[piece.slot];
    if (!spot) return;
    const at: Vec3 = [spot[0] + 3.6, 6.4, spot[2] + 2.6];
    const light = { at, colour: RED, power: 11, size: 0.5, haze: 0.3, softness: 0.006 };
    const glow = { at, width: 0.42, colour: RED, power: 14, round: true };
    lamp.failure = { light: lamps.add(light), glow: glows.add(glow) };
  }

  /** You have answered: the lamp over it goes out. */
  off(workId: string): void {
    const { timeline, reduced, sound } = this.hall;
    const slot = this.hanging.findIndex((lamp) => lamp.workId === workId);
    const lamp = this.hanging[slot];
    if (!lamp) return;
    const lit = lamp.light !== null;
    if (lit) sound?.play("switch", { at: lamp.bulb.at, weight: 0.7 });
    this.release(lamp);
    this.share();
    const gone = () => {
      lamp.run = null;
      this.burn(lamp, 0);
      lamp.raised = RAISED;
      this.pose(slot);
    };
    if (reduced || !lit) gone();
    else lamp.run = timeline.run(0.5, (k) => this.burn(lamp, Math.max(0.01, 1 - k)), { end: gone });
  }

  private release(lamp: Hanging): void {
    this.hall.timeline.stop(lamp.run);
    lamp.workId = null;
    lamp.run = null;
    if (!lamp.failure) return;
    this.hall.renderer.lamps.remove(lamp.failure.light);
    this.hall.renderer.glows.remove(lamp.failure.glow);
    lamp.failure = null;
  }

  /** Every lamp as it should hang now, without swinging. */
  reset(asked: string | null): void {
    this.asked = asked;
    this.hanging.forEach((lamp, slot) => {
      this.release(lamp);
      this.hall.timeline.stop(lamp.dimming);
      lamp.share = 1;
      lamp.shareTo = 1;
      this.burn(lamp, 0);
      lamp.raised = RAISED;
      lamp.across = 0;
      lamp.towards = 0;
      this.pose(slot);
    });
    for (const piece of this.stage.pieces.values()) this.on(piece, 0, true);
  }
}
