import type { Light } from "./palette";

/** Numbers per light: three vec4 attributes (see `gl/light-shader.ts`). */
export const LIGHT_FLOATS = 12;

export interface LightLook {
  /** Radius of its bright middle. */
  size: number;
  /** Strength of the glow around it, and how far that reaches. */
  halo?: number;
  reach?: number;
  /** Above 0 a streak fades towards its beginning. */
  taper?: number;
}

/**
 * The lights of one picture that move or change: heads of arcs, lit windows, letters in flight.
 * A light is a point, or a streak from one place to another when it moves while the shutter is open.
 */
export class LightList {
  readonly data: Float32Array;
  count = 0;

  constructor(private readonly capacity = 9600) {
    this.data = new Float32Array(capacity * LIGHT_FLOATS);
  }

  clear(): void {
    this.count = 0;
  }

  streak(from: ArrayLike<number>, to: ArrayLike<number>, color: Light, k: number, look: LightLook) {
    if (this.count >= this.capacity) return;
    const at = this.count * LIGHT_FLOATS;
    this.count++;
    const { data } = this;
    data[at] = from[0] ?? 0;
    data[at + 1] = from[1] ?? 0;
    data[at + 2] = to[0] ?? 0;
    data[at + 3] = to[1] ?? 0;
    data[at + 4] = color[0] * k;
    data[at + 5] = color[1] * k;
    data[at + 6] = color[2] * k;
    data[at + 8] = look.size;
    data[at + 9] = look.halo ?? 0;
    data[at + 10] = look.reach ?? 4;
    data[at + 11] = look.taper ?? 0;
  }

  point(at: ArrayLike<number>, color: Light, k: number, look: LightLook) {
    this.streak(at, at, color, k, look);
  }
}
