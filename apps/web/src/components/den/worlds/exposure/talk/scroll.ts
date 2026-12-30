import { ease } from "../sky/animator";

const GLIDE_MS = 760;
/** A scroll by hand is over when nothing moved for this long. */
const REST_MS = 160;

export interface ScrollOptions {
  isStill(): boolean;
  /** The first exchange on the page is reached. */
  atStart(): void;
  /** Somebody stopped scrolling. */
  cameToRest(): void;
  /** A pointer moved over the conversation. */
  moved(): void;
}

/** The two ways the conversation scrolls: gliding by itself, and by hand. */
export class Scroll {
  /**
   * Whether they scrolled to the end of the last exchange. Told by where the scroll went, because
   * a reply that is still written has a new end a moment later.
   */
  isAtEnd = false;
  private glide = 0;
  private rest: ReturnType<typeof setTimeout> | undefined;

  constructor(
    private readonly log: HTMLElement,
    private readonly options: ScrollOptions,
  ) {
    const browse = (back: boolean) => this.browse(back);
    // What is being approved scrolls by itself: reading it is not leaving it.
    const isInside = ({ target }: Event) => target instanceof Element && target.closest(".exact");
    log.addEventListener("wheel", (event) => isInside(event) || browse(event.deltaY < 0), {
      passive: true,
    });
    log.addEventListener("touchmove", (event) => isInside(event) || browse(true), {
      passive: true,
    });
    log.addEventListener("keydown", (event) => {
      if (!isInside(event) && /^(Arrow|Page|Home|End)/.test(event.key))
        browse(/Up$|^Home$/.test(event.key));
    });
    log.addEventListener("scroll", () => {
      if (!this.browsing) return;
      this.lookForEnd();
      if (this.isAtTop) options.atStart();
      this.restSoon();
    });
    log.addEventListener("pointermove", () => options.moved(), { passive: true });
  }

  /**
   * The person has scrolled away from where the conversation goes on: nothing moves them from
   * there. What they scroll past is all there to read, not only the exchange at the still point.
   */
  get browsing(): boolean {
    return this.log.classList.contains("browsing");
  }
  set browsing(on: boolean) {
    this.log.classList.toggle("browsing", on);
  }

  private lookForEnd(): void {
    const { scrollTop, clientHeight, scrollHeight } = this.log;
    this.isAtEnd = scrollTop + clientHeight >= scrollHeight - 8;
  }
  private get isAtTop(): boolean {
    return this.log.scrollTop < this.log.clientHeight / 2;
  }

  /** Somebody scrolls by hand. */
  browse(isBack: boolean): void {
    cancelAnimationFrame(this.glide);
    this.browsing = true;
    this.lookForEnd();
    // At the very top nothing scrolls any more, so this asks as well.
    if (isBack && this.isAtTop) this.options.atStart();
    // And where nothing scrolls at all it is over as well.
    this.restSoon();
  }

  private restSoon(): void {
    clearTimeout(this.rest);
    this.rest = setTimeout(() => this.options.cameToRest(), REST_MS);
  }

  to(place: number, smoothly: boolean): void {
    const { log } = this;
    cancelAnimationFrame(this.glide);
    const from = log.scrollTop;
    if (!smoothly || this.options.isStill() || Math.abs(place - from) < 2) {
      log.scrollTop = place;
      return;
    }
    const began = performance.now();
    const step = (now: number) => {
      const u = Math.min(1, Math.max(0, (now - began) / GLIDE_MS));
      log.scrollTop = from + (place - from) * ease.inOut(u);
      if (u < 1) this.glide = requestAnimationFrame(step);
    };
    this.glide = requestAnimationFrame(step);
  }

  destroy(): void {
    cancelAnimationFrame(this.glide);
    clearTimeout(this.rest);
  }
}
