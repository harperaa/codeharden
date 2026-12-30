/** What a graphics card draws. The picture stays the same picture; only its fineness changes. */
export interface Quality {
  /** Pixels of the hall itself. The words are the browser's own, always at full sharpness. */
  pixels: number;
  hazeSteps: number;
  shadowTaps: number;
}

export const QUALITIES: readonly [Quality, ...Quality[]] = [
  { pixels: 4.8e6, hazeSteps: 10, shadowTaps: 4 },
  { pixels: 2.1e6, hazeSteps: 9, shadowTaps: 4 },
  { pixels: 1.15e6, hazeSteps: 7, shadowTaps: 3 },
  { pixels: 6.2e5, hazeSteps: 6, shadowTaps: 2 },
  { pixels: 3.6e5, hazeSteps: 4, shadowTaps: 1 },
];
export const LOWEST_QUALITY = QUALITIES.length - 1;
/** From here on movement is drawn thirty times a second instead of sixty. */
export const HALF_RATE_FROM = 3;

/** Cards built into a processor start lower down, so the first seconds are smooth there too. */
const BUILT_IN = /swiftshader|basic render|intel|radeon\(tm\) (vega \d+ )?graphics|mali|adreno/i;

/** Where a card starts. The finest picture is only for one that has shown it has room for it. */
export function firstQuality(gl: WebGLRenderingContext | WebGL2RenderingContext): number {
  const info = gl.getExtension("WEBGL_debug_renderer_info");
  const name = info ? String(gl.getParameter(info.UNMASKED_RENDERER_WEBGL)) : "";
  return BUILT_IN.test(name) ? HALF_RATE_FROM : 1;
}

/** Milliseconds one picture may take: of the card itself, or from asking for it to having it. */
const MAY_COST = { full: 12, half: 25 };
const MAY_TAKE = { full: 25, half: 44 };
/** A finer picture has to fit this share of that, or the next busy moment would undo it. */
const ROOM = 0.75;
/** Pictures with that much room before a finer one is tried, and where the card doesn't say. */
const PROOF = { known: 60, guessed: 600 };
/** Pictures that were too much before a coarser one: a single slow one decides nothing. */
const TOO_MANY = 12;
/** Browsers hold a covered window to a picture a second: that says nothing about the card. */
const HELD_BACK_MS = 900;

const limitOf = (may: typeof MAY_COST, quality: number) =>
  quality >= HALF_RATE_FROM ? may.half : may.full;

/**
 * Finds the finest picture a card can keep up with, and goes on looking: a card that was busy with
 * something else for a moment gets its fine picture back.
 */
export class Fineness {
  private late = 0;
  private spare = 0;
  /** Each time a finer picture turned out to be too much, the next try waits twice as long. */
  private patience = 1;
  private wasRaised = false;

  /** What the card says a picture of `quality` cost it. Says which quality comes next. */
  cost(ms: number, quality: number, pixelsAt: (quality: number) => number): number {
    const finer = Math.max(0, quality - 1);
    const then = (ms * pixelsAt(finer)) / pixelsAt(quality);
    const hasRoom = then < limitOf(MAY_COST, finer) * ROOM;
    return this.next(quality, ms > limitOf(MAY_COST, quality), hasRoom, PROOF.known);
  }

  /** The same where the card doesn't say: by how long the page waited for the picture. */
  took(ms: number, quality: number): number {
    if (ms <= 0 || ms >= HELD_BACK_MS || !document.hasFocus()) return quality;
    const isLate = ms > limitOf(MAY_TAKE, quality);
    return this.next(quality, isLate, !isLate, PROOF.guessed);
  }

  private next(quality: number, isLate: boolean, hasRoom: boolean, proof: number): number {
    this.late = isLate ? this.late + 1 : Math.max(0, this.late - 0.3);
    this.spare = hasRoom ? this.spare + 1 : Math.max(0, this.spare - 3);
    if (this.late > TOO_MANY && quality < LOWEST_QUALITY) {
      if (this.wasRaised) this.patience = Math.min(32, this.patience * 2);
      return this.change(quality + 1, false);
    }
    if (quality > 0 && this.spare > proof * this.patience) return this.change(quality - 1, true);
    return quality;
  }

  private change(quality: number, isRaised: boolean): number {
    this.late = this.spare = 0;
    this.wasRaised = isRaised;
    return quality;
  }
}
