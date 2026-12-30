import type { Glow } from "../gl/glows";
import { LAMP_SHAPE, type Lamp } from "../gl/lamp";
import { SEARCHLIGHT } from "./colours";
import type { HallContext } from "./context";
import { mix3, towards, type Vec3 } from "./math";
import { HALL } from "./plan";
import type { HeldSound } from "./sound-port";
import type { Run } from "./timeline";

/** Where new work is set down: the beam rests there while the scout files what it found. */
const INTAKE: Vec3 = [HALL.tracks[2], 3, -36];
const STILL: Vec3 = [HALL.tracks[2], 3, -52];
/** After this long it looks more slowly, and is drawn half as often: a scout can take an hour. */
const LONG_LOOK = 12;

/**
 * The scout: a thin searchlight high in the hall. It burns only while a scout is really looking,
 * sweeps the floor and the steel, and stops on what it finds.
 */
export class Searchlight {
  private readonly bulb: Glow;
  private lamp: Lamp | null = null;
  private run: Run | null = null;
  private motor: HeldSound | null = null;
  private looking = false;
  private filing = false;
  private level = 0;
  /** Seconds it still rests on what it found. */
  private resting = 0;
  /** Where along its sweep it is, and how long it has been at it. */
  private sweep = 0;
  private since = 0;
  private target: Vec3 = [-14, 6, -76];

  constructor(private readonly hall: HallContext) {
    const at: Vec3 = [0, 0, 0];
    this.bulb = hall.renderer.glows.add({ at, width: 0.7, colour: SEARCHLIGHT, round: true });
  }

  /** Follows the scouts of every project: on while any of them looks. */
  follow(): void {
    const scouts = this.hall.engine.state.projects.flatMap((p) => (p.scout ? [p.scout] : []));
    const wasLooking = this.looking;
    this.looking = scouts.length > 0;
    this.filing = scouts.some((scout) => scout.phase === "filing");
    if (this.looking !== wasLooking) this.stir();
    if (!this.looking || this.lamp) return;
    const at: Vec3 = [this.hall.layout.narrow ? -4.5 : -9.5, 19.4, -45];
    this.bulb.at = at;
    this.lamp = this.hall.renderer.lamps.add({
      at,
      colour: SEARCHLIGHT,
      shape: LAMP_SHAPE.cone,
      width: 0.9955,
      haze: 2.5,
      bounce: 0.12,
      softness: 0.0024,
      size: 0.5,
    });
    if (!this.lamp) return;
    this.level = 0;
    this.sweep = 0;
    this.since = 0;
    this.motor = this.hall.sound?.hold("motor", at) ?? null;
    this.go();
  }

  /** It has seen something: the beam holds still and brightens. */
  found(): void {
    this.resting = 0.75;
    this.stir();
  }
  /** Without movement it stands still between two changes, and nothing is drawn for it. */
  private stir(): void {
    if (this.lamp && !this.run) this.go();
  }

  private wanted(): Vec3 {
    if (this.filing) return INTAKE;
    const t = this.sweep;
    // Along the floor from wall to wall, now and then up the steel.
    return [
      HALL.centre - Math.cos(t * 1.5) * 19,
      4 + Math.max(0, Math.sin(t * 2.1 - 0.4)) * 9,
      -66 - Math.sin(t * 0.9) * 16,
    ];
  }

  private go(): void {
    let last = 0;
    const { reduced, renderer, timeline } = this.hall;
    const step = (_: number, seconds: number) => {
      const { lamp } = this;
      if (!lamp) return;
      const dt = Math.max(0, seconds - last);
      last = seconds;
      this.since += dt;
      this.resting = Math.max(0, this.resting - dt);
      const moving = !reduced && this.resting === 0;
      const pace = this.since > LONG_LOOK && !this.filing ? 0.35 : 1;
      if (moving) this.sweep += dt * pace;
      const before = lamp.direction;
      if (reduced) this.target = STILL;
      else if (moving)
        this.target = mix3(this.target, this.wanted(), 1 - Math.exp(-dt * (this.filing ? 7 : 5)));
      const bright = this.looking ? (this.resting > 0 ? 1.75 : 1) : 0;
      this.level += (bright - this.level) * (1 - Math.exp(-dt * 7));
      lamp.power = 3300 * this.level;
      this.bulb.power = 13 * this.level;
      lamp.direction = towards(lamp.at, this.target);
      if (!moving) this.motor?.update(0);
      else {
        renderer.lamps.move(lamp, lamp.at);
        const turned = Math.hypot(...lamp.direction.map((v, i) => v - (before[i] ?? 0)));
        this.motor?.update(Math.min(1, (turned / Math.max(dt, 0.01)) * 1.4) * this.level);
      }
    };
    const end = () => {
      this.run = null;
      if (!this.looking && this.level <= 0.02) this.putOut();
      else if (!reduced || !this.looking || Math.abs(this.level - 1) > 0.01) this.go();
    };
    this.run = timeline.run(1, step, { end, smooth: this.since < LONG_LOOK && !reduced });
  }

  private putOut(): void {
    this.hall.renderer.lamps.remove(this.lamp);
    this.lamp = null;
    this.bulb.power = 0;
    this.motor?.stop();
    this.motor = null;
  }

  reset(): void {
    this.hall.timeline.stop(this.run);
    this.run = null;
    this.resting = 0;
    this.putOut();
    this.follow();
  }
}
