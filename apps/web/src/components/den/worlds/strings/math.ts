/** Small numbers work shared by the whole world. Pure. */

export type Vec3 = [x: number, y: number, z: number];
export interface Point {
  x: number;
  y: number;
}
/** A rectangle in the world's own pixels, measured from the top left of its root. */
export interface Box {
  left: number;
  right: number;
  top: number;
  bottom: number;
}

export const clamp = (value: number, low = 0, high = 1) => Math.max(low, Math.min(high, value));
export const lerp = (from: number, to: number, t: number) => from + (to - from) * t;
export const lerp3 = (from: Vec3, to: Vec3, t: number): Vec3 => [
  lerp(from[0], to[0], t),
  lerp(from[1], to[1], t),
  lerp(from[2], to[2], t),
];
export const easeOut = (t: number) => 1 - (1 - clamp(t)) ** 4;
export const smooth = (t: number) => {
  const u = clamp(t);
  return u * u * (3 - 2 * u);
};

/** An angle as its shortest turn, between -π and π. */
export const shortTurn = (angle: number) => Math.atan2(Math.sin(angle), Math.cos(angle));

/** The room every string's place on the rim is measured in. */
export const FULL_TURN = Math.PI * 2;

/** A value on a spring: `perSecond` is how often it would swing, `calm` 1 never overshoots. */
export class Spring {
  value: number;
  target: number;
  calm: number;
  private speed = 0;
  private stiffness: number;

  constructor(value = 0, perSecond = 2, calm = 1) {
    this.value = value;
    this.target = value;
    this.stiffness = perSecond * FULL_TURN;
    this.calm = calm;
  }

  /** Changes how it moves from now on. */
  tune(perSecond: number, calm = this.calm): void {
    this.stiffness = perSecond * FULL_TURN;
    this.calm = calm;
  }

  /** Is there at once, without moving. */
  jump(value: number): void {
    this.value = value;
    this.target = value;
    this.speed = 0;
  }

  get still(): boolean {
    return Math.abs(this.value - this.target) < 0.0006 && Math.abs(this.speed) < 0.004;
  }

  /** Moves on by `seconds`; false when it already rests. */
  step(seconds: number): boolean {
    if (this.still) {
      this.value = this.target;
      this.speed = 0;
      return false;
    }
    const steps = Math.ceil(seconds / 0.008);
    const h = seconds / steps;
    for (let i = 0; i < steps; i++) {
      const pull = -(this.stiffness ** 2) * (this.value - this.target);
      const drag = 2 * this.calm * this.stiffness * this.speed;
      this.speed += (pull - drag) * h;
      this.value += this.speed * h;
    }
    return true;
  }
}
