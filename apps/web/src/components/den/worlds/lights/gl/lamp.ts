import type { Rgb, Vec3 } from "../scene/math";

/** How a lamp sends its light out. The numbers are read by `shaders/lamps.ts`. */
export const LAMP_SHAPE = { all: 0, cone: 1, sheet: 2, door: 3 } as const;

export interface LampSpec {
  at: Vec3;
  colour: Rgb;
  power?: number;
  /** Metres across; bigger is softer up close. */
  size?: number;
  shape?: (typeof LAMP_SHAPE)[keyof typeof LAMP_SHAPE];
  /** Where a cone points, or the direction a sheet is thin in. */
  direction?: Vec3;
  /** Cone: cosine of its half angle. Sheet: how thick, as a sine. */
  width?: number;
  /** How much of it comes back off the hall, and how much shows in the haze. */
  bounce?: number;
  haze?: number;
  softness?: number;
  shadows?: boolean;
  /** Metres after which its glow in the haze is mostly gone. */
  reach?: number;
  /**
   * Set on the light of agents' work: the power at which one counts as a whole lamp. Together they
   * share one budget, so many at once stay separate pools and the dark stays dark.
   */
  shareOf?: number;
}
export interface Lamp extends Required<LampSpec> {
  readonly tile: number;
}
