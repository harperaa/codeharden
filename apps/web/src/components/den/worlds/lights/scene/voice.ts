import type { Lamp } from "../gl/lamp";
import type { HallContext } from "./context";
import type { Vec3 } from "./math";
import type { Run } from "./timeline";

const FULL = 46;

/** The orchestrator's words light the nearest steel while they are being said. */
export class Voice {
  private lamp: Lamp | null = null;
  private wanted = 0;
  private run: Run | null = null;

  constructor(
    private readonly hall: HallContext,
    /** Where on the page the words are, as a point in the hall. */
    private readonly mouth: () => Vec3,
  ) {}

  speak(): void {
    const { renderer, timeline } = this.hall;
    this.lamp ??= renderer.lamps.add({
      at: this.mouth(),
      colour: [0.8, 0.9, 1],
      size: 1.2,
      haze: 0.03,
      bounce: 1.5,
      shadows: false,
    });
    this.wanted = FULL;
    if (this.run || !this.lamp) return;
    this.lamp.at = this.mouth();
    let last = timeline.now;
    const glow = () => {
      if (!this.lamp) return;
      const frames = (timeline.now - last) * 30;
      last = timeline.now;
      this.wanted *= 0.93 ** frames;
      this.lamp.power += (this.wanted - this.lamp.power) * (1 - 0.8 ** frames);
    };
    const again = () => {
      this.run = null;
      if (this.wanted > 0.4) this.run = timeline.run(0.4, glow, { end: again });
      else if (this.lamp) this.lamp.power = 0;
    };
    this.run = timeline.run(0.4, glow, { end: again });
  }

  reset(): void {
    this.hall.renderer.lamps.remove(this.lamp);
    this.hall.timeline.stop(this.run);
    this.lamp = null;
    this.run = null;
    this.wanted = 0;
  }
}
