import { LAMP_SHAPE, type Lamp } from "../gl/lamp";
import type { HallContext } from "./context";
import { smooth, type Vec3 } from "./math";
import { HALL } from "./plan";

/** The light of your own door as you come in: it falls down the whole hall, narrows, and is gone. */
export class Entrance {
  private lamp: Lamp | null = null;

  constructor(private readonly hall: HallContext) {}

  open(): void {
    const { timeline, renderer, layout } = this.hall;
    const at: Vec3 = [layout.view.x + 0.9, 7.2, layout.view.z + 12];
    const [alongX, alongZ] = [HALL.centre - at[0], HALL.door - at[2]];
    const length = Math.hypot(alongX, alongZ);
    const lamp = renderer.lamps.add({
      at,
      colour: [0.9, 0.95, 1],
      size: 1.2,
      shape: LAMP_SHAPE.sheet,
      width: 0.12,
      direction: [-alongZ / length, 0, alongX / length],
      haze: 0.045,
      bounce: 0.04,
      softness: 0.0016,
    });
    if (!lamp) return;
    this.lamp = lamp;
    const close = (k: number) => {
      lamp.width = 0.0022 + 0.115 * (1 - smooth(0.16, 1, k)) ** 1.5;
      lamp.power = 21000 * smooth(0, 0.05, k) * smooth(1, 0.94, k);
    };
    timeline.run(2.9, close, { smooth: true, end: () => this.reset() });
  }

  /** Also while it still burns: whatever empties the timeline would leave it hanging in the hall. */
  reset(): void {
    this.hall.renderer.lamps.remove(this.lamp);
    this.lamp = null;
  }
}
