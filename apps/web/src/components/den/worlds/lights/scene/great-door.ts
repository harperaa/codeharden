import { leafGeometry } from "../gl/hall-stations";
import { LAMP_SHAPE, type Lamp } from "../gl/lamp";
import type { Solid } from "../gl/renderer";
import { GREEN } from "./colours";
import type { HallContext } from "./context";
import { ease, mix, smooth, type Vec3 } from "./math";
import { HALL } from "./plan";
import type { Piece, Stage } from "./stage";
import type { Run } from "./timeline";

/** Half the gap: while something stands at the door waiting for its checks, and when one ships. */
const AJAR = 0.11;
const OPEN = 4.2;
/** Work the person asked for themselves opens it further, and longer. */
const WIDE = 9.2;
const OUTSIDE: Vec3 = [HALL.centre, 13, -335];
const SEAM: Vec3 = [HALL.centre, 6, HALL.door];

/** The great door at the far end. Behind it is main. */
export class GreatDoor {
  /** Half the gap between the leaves, in metres. */
  gap = 0;
  readonly leaves: [left: Solid, right: Solid];
  private light: Lamp | null = null;
  private run: Run | null = null;

  constructor(
    private readonly hall: HallContext,
    private readonly stage: Stage,
  ) {
    this.leaves = [hall.renderer.add(leafGeometry(-1)), hall.renderer.add(leafGeometry(1))];
    this.set(0);
  }

  /** Whether anything stands at the door, through review and waiting for its checks. */
  private resting(): number {
    if (this.hall.engine.state.stopped) return 0;
    for (const piece of this.stage.pieces.values()) if (piece.zone === "merge") return AJAR;
    return 0;
  }

  private set(gap: number): void {
    const { lamps, shared } = this.hall.renderer;
    this.gap = gap;
    this.leaves.forEach((leaf, i) => {
      leaf.mesh.position.set(HALL.centre + (i ? gap : -gap), 0, HALL.door);
      leaf.moved();
    });
    this.stage.solidsMoved = true;
    shared.uDoor.value.z = gap;
    shared.uOutside.value.set(...GREEN).multiplyScalar(gap > 0 ? 1.5 : 0);
    if (gap <= 0) {
      lamps.remove(this.light);
      this.light = null;
      return;
    }
    this.light ??= lamps.add({
      at: OUTSIDE,
      colour: GREEN,
      shape: LAMP_SHAPE.door,
      size: 1,
      softness: 0.004,
    });
    if (!this.light) return;
    // A crack of light has to be stronger to be seen at all, and catches in the haze.
    this.light.power = mix(1.5e6, 7.5e5, smooth(0, 6, gap));
    this.light.bounce = 0.0009 * gap;
    this.light.haze = mix(0.7, 0.062, smooth(0, 1.3, gap));
    lamps.move(this.light, OUTSIDE);
  }

  reset(): void {
    this.hall.timeline.stop(this.run);
    this.run = null;
    this.hall.renderer.lamps.remove(this.light);
    this.light = null;
    this.set(this.resting());
  }

  /** Opens a crack, or shuts, as something comes to stand before it or doesn't any more. */
  settle(): void {
    const from = this.gap;
    const to = this.resting();
    if (this.run || to === from) return;
    if (this.hall.reduced) {
      this.set(to);
      return;
    }
    this.hall.sound?.play("bolts", { at: SEAM, weight: 0.35 });
    this.run = this.hall.timeline.run(0.8, (k) => this.set(mix(from, to, ease(k))), {
      end: () => {
        this.run = null;
        this.settle();
      },
    });
  }

  /** It ships. */
  ship(piece: Piece, own: boolean): void {
    const { timeline, reduced, sound } = this.hall;
    const wide = Math.max(own ? WIDE : OPEN, this.gap);
    if (reduced) {
      sound?.play("bolts", { at: SEAM, weight: 0.8 });
      sound?.play("outside", { at: SEAM, weight: 1, seconds: own ? 6 : 3.6 });
      this.hall.dissolve(() => {
        this.stage.leave(piece, 0);
        this.set(wide);
      });
      timeline.after(own ? 6 : 3.6, () => this.hall.dissolve(() => this.set(this.resting())));
      return;
    }
    const from = this.gap;
    const opening = own ? 1.7 : 1.05;
    const shutting = opening + (own ? 2.2 : 1);
    const shut = shutting + (own ? 1.9 : 1.2);
    timeline.stop(this.run);
    this.stage.leave(piece, own ? 0.7 : 0.35);
    const step = (_: number, seconds: number) => {
      if (seconds < opening) this.set(mix(from, wide, ease(seconds / opening)));
      else if (seconds < shutting) this.set(wide);
      else this.set(mix(wide, this.resting(), ease((seconds - shutting) / (shut - shutting))));
    };
    this.run = timeline.run(shut, step, {
      smooth: true,
      end: () => {
        this.run = null;
        this.settle();
      },
    });
    const weight = own ? 1 : 0.6;
    sound?.play("bolts", { at: SEAM, weight });
    sound?.play("door", { at: SEAM, weight, seconds: opening });
    sound?.play("outside", { at: SEAM, weight, seconds: shut });
    sound?.play("door", { at: SEAM, weight, seconds: shut - shutting, delay: shutting });
    sound?.play("bolts", { at: SEAM, weight: weight * 0.8, delay: shut - 0.12 });
  }
}
