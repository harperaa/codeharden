export type Ease = (u: number) => number;

export const ease = {
  linear: (u) => u,
  in: (u) => u * u * u,
  out: (u) => 1 - (1 - u) ** 3,
  soft: (u) => u * u * (3 - 2 * u),
  inOut: (u) => (u < 0.5 ? 4 * u * u * u : 1 - (-2 * u + 2) ** 3 / 2),
} satisfies Record<string, Ease>;

export interface RunOptions {
  ease?: Ease;
  /** Milliseconds before it begins. */
  delay?: number;
  /** Movement needs every frame; a slow change of colour does not (`false`). */
  smooth?: boolean;
  done?: () => void;
}

interface Running extends Required<Pick<RunOptions, "ease" | "smooth">> {
  at: number;
  ms: number;
  apply: (u: number) => void;
  done?: () => void;
}

/**
 * Timed changes, stepped by the drawing loop so nothing runs while nothing is drawn. With reduced
 * motion each one jumps to its end, and the loop cross-fades the whole picture instead.
 */
export class Animator {
  reduced = false;
  private readonly running = new Set<Running>();
  private readonly wake: () => void;

  constructor(wake: () => void) {
    this.wake = wake;
  }

  run(ms: number, apply: (u: number) => void, options: RunOptions = {}): void {
    if (this.reduced) {
      apply(1);
      options.done?.();
      this.wake();
      return;
    }
    this.running.add({
      at: performance.now() + (options.delay ?? 0),
      ms,
      apply,
      ease: options.ease ?? ease.inOut,
      smooth: options.smooth ?? true,
      done: options.done,
    });
    this.wake();
  }

  /** Moves everything on to `now`. Says whether anything is left, and whether it needs every frame. */
  step(now: number): { active: boolean; smooth: boolean } {
    let smooth = false;
    for (const change of [...this.running]) {
      const u = (now - change.at) / change.ms;
      if (u < 0) continue;
      change.apply(change.ease(Math.min(1, u)));
      if (u < 1) {
        smooth ||= change.smooth;
      } else {
        this.running.delete(change);
        change.done?.();
      }
    }
    return { active: this.running.size > 0, smooth };
  }

  clear(): void {
    this.running.clear();
  }
}
