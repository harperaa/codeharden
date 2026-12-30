import { pageHidden } from "@/lib/page-hidden";
import { Pace } from "../../../model/pace";

/** A frame every 26 ms or so is enough for a twinkle; movement asks for every frame. */
const CALM_FRAME_MS = 26;
/** Sixty pictures a second are plenty, also on faster screens. */
const LEAST_MS = 13;

/**
 * When the sky is drawn: every frame while something moves, less often while it only twinkles, and
 * never while nobody can see it, somebody types on a slow computer, or nothing asks for it.
 */
export class Frames {
  private readonly pace: Pace;
  private request = 0;
  private timer: ReturnType<typeof setTimeout> | undefined;
  private last = 0;

  constructor(
    canvas: HTMLCanvasElement,
    private readonly draw: (now: number) => void,
    private readonly giveUp: (reason: unknown) => void,
  ) {
    this.pace = new Pace(canvas, giveUp);
  }

  stop(): void {
    cancelAnimationFrame(this.request);
    clearTimeout(this.timer);
    this.pace.destroy();
  }

  wake(smoothly: boolean): void {
    if (this.request || pageHidden()) return;
    if (smoothly) {
      clearTimeout(this.timer);
      this.timer = undefined;
      this.ask();
    } else if (this.timer === undefined) this.wakeIn(CALM_FRAME_MS);
  }

  private wakeIn(ms: number): void {
    clearTimeout(this.timer);
    this.pace.asked(ms);
    this.timer = setTimeout(() => {
      this.timer = undefined;
      if (!this.request) this.ask();
    }, ms);
  }

  private ask(): void {
    this.pace.asked();
    this.request = requestAnimationFrame(this.frame);
  }

  private frame = (now: number): void => {
    this.request = 0;
    if (pageHidden()) return;
    if (now - this.last < LEAST_MS && now >= this.last) {
      this.ask();
      return;
    }
    const wait = this.pace.arrived();
    if (wait > 0) {
      this.wakeIn(wait);
      return;
    }
    this.last = now;
    try {
      this.draw(now);
      this.pace.drawn();
    } catch (error) {
      this.giveUp(error);
    }
  };
}
