import { glide } from "./letters";
import { clamp, lerp } from "./metrics";

interface Spot {
  x: number;
  y: number;
  size: number;
  /** How much heavier than usual: the full stop takes the weight when everything stops. */
  mass: number;
}

/** Something that is not a word but travels with them: the full stop and the caret. */
export class Body {
  private spot: Spot = { x: 0, y: 0, size: 0, mass: 1 };
  private travel: { from: Spot; to: Spot; at: number; duration: number } | null = null;
  private isDirty = false;
  isPlaced = false;

  constructor(private readonly draw: (spot: Spot) => void) {}

  get at(): Readonly<Spot> {
    return this.travel?.to ?? this.spot;
  }

  go(
    to: Omit<Spot, "mass"> & { mass?: number },
    {
      delay = 0,
      duration = 860,
      cut = false,
    }: { delay?: number; duration?: number; cut?: boolean } = {},
  ): void {
    const next = { mass: 1, ...to };
    if (!this.isPlaced || cut) {
      this.isPlaced = this.isDirty = true;
      this.spot = next;
      this.travel = null;
      return;
    }
    const { x, y, size, mass } = this.at;
    const isThere =
      Math.abs(x - next.x) < 0.2 && Math.abs(y - next.y) < 0.2 && Math.abs(size - next.size) < 0.05;
    if (isThere && mass === next.mass) return;
    this.travel = { from: { ...this.spot }, to: next, at: performance.now() + delay, duration };
  }

  /** Whether it is still on its way. */
  frame(now: number): boolean {
    const { travel } = this;
    if (!travel && !this.isDirty) return false;
    this.isDirty = false;
    if (travel) {
      const p = clamp((now - travel.at) / travel.duration);
      const e = glide(p);
      for (const key of ["x", "y", "size", "mass"] as const)
        this.spot[key] = lerp(travel.from[key], travel.to[key], e);
      if (p >= 1) this.travel = null;
    }
    this.draw(this.spot);
    return this.travel !== null;
  }
}
