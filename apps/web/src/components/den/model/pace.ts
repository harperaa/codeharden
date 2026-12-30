import { onPageHidden } from "@/lib/page-hidden";

/** A picture that takes longer than this is slow: ten a second. */
export const SLOW_MS = 100;
/** Longer than this is no pace at all: the computer slept, or something stood in the way. */
const PAUSE_MS = 4000;
/** One picture counts for at most this much, so a single long one can't decide anything. */
const MOST_MS = 1000;
/** A world that has never kept up here is given up after this much slowness. */
const NEW_MS = 4000;
/** One that has is only busy with something else, until it has been slow for this long. */
const PROVEN_MS = 20_000;
/** Drawing well for this long proves that it can. */
const PROOF_MS = 3000;
/** After the page comes back, the first pictures say nothing. */
const RETURN_MS = 1500;
/** From this on, pictures and typed letters get in each other's way: fewer than 40 a second. */
const IN_THE_WAY_MS = 25;
/** How soon to ask again whether the card has finished. */
const POLL_MS = 8;
/** The picture stands still until nobody has pressed a key for this long. */
const TYPING_MS = 500;

/** Why a world was left: this computer can't draw it fast enough to be used. */
export class TooSlowError extends Error {
  constructor() {
    super("This computer draws it too slowly");
  }
}

/**
 * How fast a world gets its pictures, by the time from asking for one to having it drawn: the rests
 * between them don't count. The words always come first. Where one picture takes long, the next
 * waits while somebody types; and where every picture does, the world gives up its place to one
 * that needs no graphics card.
 */
export class Pace {
  private askedAt: number | null = null;
  private since: number | null = null;
  private sent: WebGLSync | null = null;
  private drawnAt = Number.NEGATIVE_INFINITY;
  private ignoreUntil = 0;
  private typedAt = Number.NEGATIVE_INFINITY;
  /** How long a picture takes, evened out over the last few. */
  private usual = 0;
  private slow = 0;
  private good = 0;
  private isOver = false;
  private readonly offHidden = onPageHidden(() => this.interrupted());
  /** What the card was still to answer was lost with everything else it had. */
  private readonly forget = () => {
    this.sent = null;
  };

  constructor(
    /** What the world draws on with WebGL 2. */
    private readonly canvas: HTMLCanvasElement,
    private readonly giveUp: (reason: TooSlowError) => void,
    private readonly now: () => number = () => performance.now(),
  ) {
    canvas.addEventListener("webglcontextrestored", this.forget);
    window.addEventListener("keydown", this.typed, { capture: true, passive: true });
    window.addEventListener("input", this.typed, { capture: true, passive: true });
  }

  destroy(): void {
    this.isOver = true;
    this.offHidden();
    this.canvas.removeEventListener("webglcontextrestored", this.forget);
    window.removeEventListener("keydown", this.typed, true);
    window.removeEventListener("input", this.typed, true);
  }

  /**
   * A picture is wanted now, or in `later` milliseconds. A timer that comes late is slowness too,
   * so what was wanted first counts, not when it was finally asked for.
   */
  asked(later = 0): void {
    this.askedAt = Math.min(this.askedAt ?? Number.POSITIVE_INFINITY, this.now() + later);
  }

  /** The page was hidden, or is back: what was asked for before says nothing. */
  private interrupted(): void {
    this.askedAt = null;
    this.since = null;
    this.ignoreUntil = this.now() + RETURN_MS;
  }

  /**
   * The browser is ready for the picture that was asked for. Says how long it has to wait all the
   * same, in milliseconds, because somebody types.
   */
  arrived(): number {
    if (this.usual >= IN_THE_WAY_MS) {
      const typing = this.typedAt + TYPING_MS - this.now();
      if (typing > 0) {
        this.askedAt = null;
        return typing;
      }
      if (this.isStillDrawing) return POLL_MS;
    }
    this.since = this.askedAt;
    this.askedAt = null;
    return 0;
  }

  /** Whether the card is still at the last picture. More of them in a row only delay the letters. */
  private get isStillDrawing(): boolean {
    const { gl, sent } = this;
    if (!gl || !sent || gl.isContextLost()) return false;
    // Null when it can't be asked any more, which is no reason to wait for it.
    if (gl.getSyncParameter(sent, gl.SYNC_STATUS) === gl.UNSIGNALED) return true;
    gl.deleteSync(sent);
    this.sent = null;
    return false;
  }
  private get gl(): WebGL2RenderingContext | null {
    return this.canvas.getContext("webgl2");
  }

  /**
   * The picture that was asked for has been drawn. `isLast`: nothing can be left out of it any more
   * to make it faster. Says how long it took, in milliseconds; 0 when that means nothing.
   */
  drawn(isLast = true): number {
    const now = this.now();
    const { since } = this;
    // The time this picture stands for; after a rest only a little of it.
    const passed = Math.min(now - this.drawnAt, SLOW_MS);
    this.since = null;
    this.drawnAt = now;
    if (since === null || this.isOver) return 0;
    const took = Math.max(0, now - since);
    if (took > PAUSE_MS || now < this.ignoreUntil) return 0;
    // A window that is covered gets a picture a second, and only one in use surely isn't.
    if (took > SLOW_MS && !document.hasFocus()) return 0;
    this.usual += (took - this.usual) * 0.25;
    if (this.usual >= IN_THE_WAY_MS) this.mark();
    if (took <= SLOW_MS) {
      this.good += passed;
      this.slow = Math.max(0, this.slow - passed * 2);
      return took;
    }
    if (!isLast) return took;
    this.slow += Math.min(took, MOST_MS);
    if (this.slow >= (this.good > PROOF_MS ? PROVEN_MS : NEW_MS)) {
      this.isOver = true;
      this.giveUp(new TooSlowError());
    }
    return took;
  }

  /** Lets the card say when it has finished everything up to here. */
  private mark(): void {
    const { gl } = this;
    if (!gl || this.sent) return;
    this.sent = gl.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE, 0);
    gl.flush();
  }

  private typed = (): void => {
    this.typedAt = this.now();
  };
}
