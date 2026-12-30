/** One stretch of movement. It has an end, and when none is left nothing is drawn. */
export interface Run {
  readonly startsAt: number;
  readonly seconds: number;
  readonly step: ((k: number, seconds: number) => void) | null;
  readonly end: (() => void) | null;
  /** Things that travel want every frame; light is fine with thirty a second. */
  readonly smooth: boolean;
}

interface RunOptions {
  end?: () => void;
  delay?: number;
  smooth?: boolean;
}

/** Everything that moves in the hall, on one clock that only runs while something does. */
export class Timeline {
  now = 0;
  private readonly runs = new Set<Run>();

  constructor(private readonly wake: () => void) {}

  /** Calls `step` with 0..1 and the seconds since the start on each drawn frame, then `end`. */
  run(seconds: number, step: Run["step"], options: RunOptions = {}): Run {
    // A rest that is cut short moves the clock on, so that comes before anything is timed by it.
    this.wake();
    const run: Run = {
      startsAt: this.now + (options.delay ?? 0),
      seconds,
      step,
      end: options.end ?? null,
      smooth: options.smooth ?? false,
    };
    this.runs.add(run);
    return run;
  }

  after(delay: number, then: () => void): Run {
    return this.run(0, null, { delay, end: then });
  }

  stop(run: Run | null | undefined): void {
    if (run) this.runs.delete(run);
  }

  clear(): void {
    this.runs.clear();
  }

  advance(seconds: number): void {
    this.now += seconds;
    for (const run of [...this.runs]) {
      const since = this.now - run.startsAt;
      if (since < 0 || !this.runs.has(run)) continue;
      if (since < run.seconds) {
        run.step?.(since / run.seconds, since);
        continue;
      }
      this.runs.delete(run);
      run.step?.(1, run.seconds);
      run.end?.();
    }
  }

  get busy(): boolean {
    return this.runs.size > 0;
  }

  get smooth(): boolean {
    for (const run of this.runs) if (run.smooth && run.startsAt <= this.now) return true;
    return false;
  }

  /** Seconds until something moves again: 0 while anything does, and no end when nothing will. */
  get idleFor(): number {
    let least = Number.POSITIVE_INFINITY;
    for (const run of this.runs) least = Math.min(least, run.startsAt - this.now);
    return Math.max(0, least);
  }
}
