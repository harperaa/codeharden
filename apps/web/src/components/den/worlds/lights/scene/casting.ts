import { blockGeometry } from "../gl/block-geometry";
import type { Lamp } from "../gl/lamp";
import type { Solid } from "../gl/renderer";
import { WARM } from "../gl/shaders/growth";
import { AMBER } from "./colours";
import type { HallContext } from "./context";
import { clamp, mix, type Vec3 } from "./math";
import { PIECE } from "./plan";
import type { HeldSound } from "./sound-port";
import type { Piece, Stage } from "./stage";
import type { Run } from "./timeline";

/** Seconds: to set from the bottom up once the last grain has closed it, and to go cold. */
const SET = 1.2;
const COLD = 15;
/** Its heat when it closes. From there it only ever falls: to `WARM` as it sets, then to cold. */
const HOT = 0.99;
/** How much faster it sets when another request is waiting. */
const HURRIED = 3;
/** The light of a whole block of glowing grains. */
const FULL_LIGHT = 125;

/** Heat, `seconds` after the last grain: one curve from white-hot to cold steel. */
export function heatAfter(seconds: number): number {
  if (seconds < SET) return mix(HOT, WARM, 1 - (1 - seconds / SET) ** 1.6);
  return WARM * (1 - clamp((seconds - SET) / (COLD - SET))) ** 1.25;
}

/**
 * The block on its carriage while it is being built: as high as the share of grains that have
 * settled, no more. The last one closes it; then it sets from the bottom up, the carriage takes
 * the weight, and it cools while it is already on its way.
 */
export class Casting {
  private readonly solid: Solid;
  private piece: Piece | null = null;
  private lamp: Lamp | null = null;
  private setting: Run | null = null;
  /** Seconds since the last grain, on a clock that runs faster while something else waits. */
  private since = 0;
  private pace = 1;
  private afterwards: (() => void) | null = null;
  /** Blocks that stand and still glow, each with its light. */
  private readonly cooling = new Map<Piece, { lamp: Lamp | null; hiss: HeldSound | null }>();

  constructor(
    private readonly hall: HallContext,
    private readonly stage: Stage,
  ) {
    this.solid = hall.renderer.add(blockGeometry(), "growth");
    this.solid.show(false);
  }

  /** An empty carriage is ready for it. */
  begin(piece: Piece): void {
    this.piece = piece;
    piece.bare = true;
    this.lamp = this.hall.renderer.lamps.add({
      at: this.beside(piece, 0),
      colour: AMBER,
      size: 2.4,
      haze: 0.09,
      bounce: 1.2,
      shadows: false,
    });
    this.stage.touch();
  }

  /** `share` of the grains have settled. */
  grow(share: number): void {
    if (!this.piece) return;
    this.show(this.piece, share, 0, HOT, -1);
    this.shine(this.lamp, this.piece, share, 1);
  }

  private show(piece: Piece, share: number, set: number, heat: number, since: number): void {
    const { uGrowth, uBlockAt, uBlockSeed } = this.hall.renderer.shared;
    uBlockAt.value.set(piece.x, piece.y, piece.z, piece.turn);
    uBlockSeed.value = piece.work.seed;
    uGrowth.value.set(share, set, heat, since);
    this.solid.show(share > 0);
    this.solid.moved();
    this.stage.solidsMoved = true;
  }

  private beside(piece: Piece, share: number): Vec3 {
    return [piece.x, PIECE.base + 0.4 + PIECE.height * 0.42 * share, piece.z + 2.9];
  }

  /** The hall follows the block: its light grows with it, and fades with its heat. */
  private shine(lamp: Lamp | null, piece: Piece, share: number, heat: number): void {
    if (!lamp) return;
    lamp.at = this.beside(piece, share);
    lamp.power = FULL_LIGHT * share ** 0.85 * heat ** 2.2;
  }

  /** The block is simply there, still hot. For whoever wants no movement. */
  stand(piece: Piece): void {
    this.begin(piece);
    this.since = SET;
    this.hall.sound?.play("close", { at: [piece.x, 4, piece.z] });
    this.finish(piece);
  }

  get busy(): boolean {
    return this.piece !== null;
  }

  /** Something else is waiting for its turn. */
  hurry(): void {
    this.pace = HURRIED;
  }

  /** The last grain has closed it. Calls `then` once it has set. */
  close(hurried: boolean, then: () => void): void {
    const { timeline, sound } = this.hall;
    const { piece } = this;
    if (!piece) return;
    this.pace = hurried ? HURRIED : 1;
    this.afterwards = then;
    this.since = 0;
    sound?.play("close", { at: [piece.x, 4, piece.z] });
    let last = timeline.now;
    const set = () => {
      this.since += (timeline.now - last) * this.pace;
      last = timeline.now;
      const { since } = this;
      // The carriage takes the weight.
      piece.y = -0.09 * Math.exp(-since * 5) * Math.sin(Math.min(Math.PI * 3, since * 15));
      piece.heat = heatAfter(since);
      this.stage.touch();
      this.show(piece, 1, clamp(since / SET), piece.heat, since);
      this.shine(this.lamp, piece, 1, piece.heat / HOT);
      if (since >= SET) this.finish(piece);
    };
    this.setting = timeline.run(Number.POSITIVE_INFINITY, set, { smooth: true });
  }

  /** It is a block like any other now; what still glows goes on cooling. */
  private finish(piece: Piece): void {
    const { lamp, since } = this;
    const { timeline, sound, renderer } = this.hall;
    timeline.stop(this.setting);
    this.setting = null;
    this.piece = null;
    this.lamp = null;
    this.solid.show(false);
    piece.bare = false;
    piece.y = 0;
    this.stage.touch();
    const hiss = sound?.hold("cool", this.beside(piece, 1)) ?? null;
    this.cooling.set(piece, { lamp, hiss });
    const cool = (_: number, seconds: number) => {
      piece.heat = heatAfter(since + seconds);
      this.stage.cooled();
      this.shine(lamp, piece, 1, piece.heat / HOT);
      hiss?.update(piece.heat, this.beside(piece, 1));
    };
    cool(0, 0);
    const end = () => {
      piece.heat = 0;
      this.stage.cooled();
      hiss?.stop();
      renderer.lamps.remove(lamp);
      this.cooling.delete(piece);
    };
    timeline.run(COLD - since, cool, { end });
    const then = this.afterwards;
    this.afterwards = null;
    then?.();
  }

  reset(): void {
    const { lamps } = this.hall.renderer;
    lamps.remove(this.lamp);
    this.lamp = null;
    this.piece = null;
    this.setting = null;
    this.afterwards = null;
    this.solid.show(false);
    for (const { lamp, hiss } of this.cooling.values()) {
      lamps.remove(lamp);
      hiss?.stop();
    }
    this.cooling.clear();
  }
}
