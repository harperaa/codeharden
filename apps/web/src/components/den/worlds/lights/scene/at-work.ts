import { HALF_RATE_FROM } from "../gl/quality";
import { BREATH } from "../gl/work-lights";
import type { HallContext } from "./context";
import type { LightShow } from "./light-show";
import { clamp, mix } from "./math";
import { HALL } from "./plan";
import type { Piece, Stage } from "./stage";
import type { Run } from "./timeline";

/** Seconds between two breaths, in which nothing has to be drawn for them. */
const REST = 4.4;
/** Seconds without a call of its agent after which a piece shows by itself that it is worked on. */
const QUIET = 8;
/** Seconds the light takes to come on, and to go. */
const FADE = 0.8;

interface Light {
  level: number;
  to: number;
  run: Run | null;
}

/**
 * Which work an agent is on, now and for as long as it is: a blue light along its carriage. A tool
 * call can take ten minutes and says nothing in between, so this follows the state, not the calls.
 * Now and then a breath runs through all of them, from you to the door, and a piece that has been
 * quiet gets a small arc.
 */
export class AtWork {
  private readonly lights = new Map<Piece, Light>();
  private breathing: Run | null = null;

  constructor(
    private readonly hall: HallContext,
    private readonly stage: Stage,
    private readonly show: LightShow,
  ) {}

  /** The engine says something else, or other pieces are here. */
  follow(atOnce = false): void {
    const pieces = new Set(this.stage.pieces.values());
    for (const [piece, { run }] of this.lights)
      if (!pieces.has(piece)) {
        this.hall.timeline.stop(run);
        this.lights.delete(piece);
      }
    for (const piece of pieces) this.turn(piece, isAtWork(piece) ? 1 : 0, atOnce);
    this.place();
    this.breathe();
  }

  private turn(piece: Piece, to: number, atOnce: boolean): void {
    const light = this.lights.get(piece) ?? { level: 0, to: 0, run: null };
    if (light.to === to) return;
    this.lights.set(piece, light);
    this.hall.timeline.stop(light.run);
    const from = light.level;
    light.to = to;
    const step = (k: number) => {
      light.level = mix(from, to, k);
      this.place();
    };
    if (atOnce || this.hall.reduced) step(1);
    else light.run = this.hall.timeline.run(FADE, step);
  }

  /** Puts every light where its carriage is. */
  place(): void {
    const { workLights } = this.hall.renderer;
    workLights.clear();
    for (const [{ x, y, z, turn, hidden }, { level }] of this.lights)
      if (level > 0 && !hidden)
        workLights.add(x, y, z, turn, level, BREATH.spread * clamp(z / HALL.door));
    workLights.done();
  }

  /** Waits, breathes, and waits again, for as long as anything is at work. */
  private breathe(): void {
    const { timeline, reduced, renderer } = this.hall;
    const isAny = [...this.lights.values()].some(({ to }) => to > 0);
    if (!isAny || reduced) {
      timeline.stop(this.breathing);
      this.breathing = null;
      renderer.workLights.breath.value = 0;
      return;
    }
    if (this.breathing) return;
    const again = () => {
      this.breathing = null;
      this.breathe();
    };
    const begin = () => {
      // A card that has no pictures to spare keeps them for what happens.
      if (renderer.quality >= HALF_RATE_FROM) {
        again();
        return;
      }
      this.show.quietly(this.quietest());
      const step = (_: number, seconds: number) => {
        renderer.workLights.breath.value = seconds;
      };
      this.breathing = timeline.run(BREATH.seconds, step, { end: again });
    };
    this.breathing = timeline.after(REST, begin);
  }

  /** What an agent works on, and has shown nothing of for the longest time. */
  private quietest(): Piece | null {
    let longest = QUIET;
    let found: Piece | null = null;
    for (const [piece, { to }] of this.lights) {
      const quiet = this.hall.timeline.now - this.show.lastOn(piece);
      if (to === 0 || quiet < longest) continue;
      longest = quiet;
      found = piece;
    }
    return found;
  }

  reset(): void {
    this.lights.clear();
    this.breathing = null;
    this.hall.renderer.workLights.breath.value = 0;
    this.follow(true);
  }
}

const isAtWork = ({ work, zone, bare }: Piece): boolean =>
  work.state === "working" && zone !== "leaving" && !bare;
