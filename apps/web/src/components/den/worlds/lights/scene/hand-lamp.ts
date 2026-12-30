import { LAMP_SHAPE, type Lamp } from "../gl/lamp";
import type { HallContext } from "./context";
import { mix, towards } from "./math";
import type { Piece } from "./stage";
import type { Run } from "./timeline";

const POWER = 900;

/**
 * Your hand is a dim lamp: pointing into the dark shows what stands there, and it goes out a
 * moment after you stop. It stays on a piece of work for as long as you point at it.
 */
export class HandLamp {
  private lamp: Lamp | null = null;
  private run: Run | null = null;
  private held = false;

  constructor(private readonly hall: HallContext) {}

  private take(): Lamp | null {
    const { x, y, z } = this.hall.renderer.view;
    this.lamp ??= this.hall.renderer.lamps.add({
      at: [x, y + 0.6, z],
      colour: [1, 0.94, 0.86],
      size: 2,
      shape: LAMP_SHAPE.cone,
      width: 0.985,
      haze: 0.02,
      bounce: 0.25,
      shadows: false,
    });
    if (this.lamp) this.lamp.at = [x, y + 0.6, z];
    return this.lamp;
  }

  private burn(step: (k: number, seconds: number) => number, seconds: number, stays: boolean) {
    this.hall.timeline.stop(this.run);
    const draw = (k: number, s: number) => {
      if (this.lamp) this.lamp.power = step(k, s);
    };
    const end = () => {
      this.run = null;
      if (stays) return;
      this.hall.renderer.lamps.remove(this.lamp);
      this.lamp = null;
    };
    this.run = this.hall.timeline.run(seconds, draw, { end });
  }

  /** Points at a place on the page. */
  point(x: number, y: number): void {
    if (this.held || this.hall.reduced) return;
    const lamp = this.take();
    if (!lamp) return;
    const from = lamp.power;
    lamp.direction = towards(lamp.at, this.hall.renderer.toHall(x, y, 60));
    const step = (k: number, seconds: number) =>
      seconds < 0.25
        ? mix(from, POWER, seconds / 0.25)
        : POWER * (1 - Math.max(0, (k - 0.3) / 0.7)) ** 1.6;
    this.burn(step, 2.2, false);
  }

  /** Stays on a piece of work until called with null. */
  hold(piece: Piece | null): void {
    this.held = piece !== null;
    const lamp = piece ? this.take() : this.lamp;
    if (!lamp) return;
    const from = lamp.power;
    if (piece) lamp.direction = towards(lamp.at, [piece.x, 4, piece.z]);
    const to = piece ? POWER * 1.5 : 0;
    this.burn((k) => mix(from, to, k), 0.22, piece !== null);
  }

  reset(): void {
    this.hall.timeline.stop(this.run);
    this.hall.renderer.lamps.remove(this.lamp);
    this.lamp = null;
    this.run = null;
    this.held = false;
  }
}
