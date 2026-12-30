import { pageHidden } from "@/lib/page-hidden";
import type { Pace } from "../../../model/pace";
import { Fineness, HALF_RATE_FROM, LOWEST_QUALITY } from "../gl/quality";
import type { Renderer } from "../gl/renderer";
import type { Timeline } from "./timeline";

/** Between two pictures while only light changes: about thirty a second. */
const LIGHT_GAP_MS = 24;
/** A wait at least this long isn't drawn through. */
const REST_SECONDS = 0.08;

/**
 * Draws only while something changes: every frame for things that travel, thirty a second for
 * light, and none at all when nothing is left to move. A graphics card that can't keep up gets a
 * coarser picture within a second or two, and one with room to spare a finer one.
 */
export class FrameLoop {
  private frame = 0;
  private timer: ReturnType<typeof setTimeout> | null = null;
  /** The timer waits for the next thing to begin, rather than for the next picture. */
  private resting = false;
  private last = 0;
  private drawn = 0;
  private readonly fineness = new Fineness();
  private stopped = false;

  constructor(
    private readonly timeline: Timeline,
    private readonly renderer: Renderer,
    private readonly pace: Pace,
    private readonly draw: () => void,
    private readonly setQuality: (quality: number) => void,
    private readonly fail: (reason: unknown) => void,
  ) {}

  /** Asks for a picture. A rest that is cut short still counts as time that passed. */
  wake = (): void => {
    if (this.frame || this.stopped || pageHidden()) return;
    const now = performance.now();
    if (this.timer !== null) {
      clearTimeout(this.timer);
      this.timer = null;
      if (this.resting) {
        this.timeline.now += Math.max(0, (now - this.last) / 1000 - 0.016);
        this.last = now - 16;
      }
    } else this.last = now;
    this.resting = false;
    this.frame = this.ask();
  };

  private ask(): number {
    this.pace.asked();
    return requestAnimationFrame(this.tick);
  }

  private tick = (now: number): void => {
    this.frame = 0;
    const wait = this.pace.arrived();
    if (wait > 0) {
      this.timer = setTimeout(this.wake, wait);
      return;
    }
    const { timeline, renderer } = this;
    const gap = now - this.drawn;
    const smooth = timeline.smooth;
    const least = renderer.quality >= HALF_RATE_FROM ? 28 : 13;
    if (smooth && gap < least) {
      this.frame = this.ask();
      return;
    }
    const seconds = Math.max(0, Math.min(0.06, (now - this.last) / 1000));
    this.last = now;
    this.drawn = now;
    try {
      timeline.advance(seconds);
      this.draw();
    } catch (reason) {
      this.stop();
      this.fail(reason);
      return;
    }
    this.keepUp();
    if (this.frame || this.timer !== null || !timeline.busy) return;
    const rest = timeline.idleFor;
    this.resting = rest > REST_SECONDS;
    if (timeline.smooth) this.frame = this.ask();
    else {
      const wait = this.resting ? rest * 1000 : LIGHT_GAP_MS;
      this.pace.asked(wait);
      this.timer = setTimeout(this.wake, wait);
    }
  };

  private keepUp(): void {
    const { renderer, fineness } = this;
    const { quality, cost } = renderer;
    const took = this.pace.drawn(quality === LOWEST_QUALITY);
    let next = quality;
    if (!cost.isKnown) next = fineness.took(took, quality);
    for (const ms of cost.read())
      if (next === quality) next = fineness.cost(ms, quality, (q) => renderer.pixelsAt(q));
    if (next !== quality) this.setQuality(next);
  }

  pause(): void {
    cancelAnimationFrame(this.frame);
    if (this.timer !== null) clearTimeout(this.timer);
    this.frame = 0;
    this.timer = null;
    this.resting = false;
  }

  stop(): void {
    this.stopped = true;
    this.pause();
  }
}
