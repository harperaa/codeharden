import type { DeadlineTimer } from "../../src/harden/sandboxes/driver-deadline";

/**
 * A deadline timer that fires only when the test says so (no real timers): `fire()` runs every
 * pending deadline, as if its time had passed.
 */
export interface ManualTimer extends DeadlineTimer {
  /** Deadlines waiting now. */
  pending(): number;
  /** Fire every pending deadline; the number fired. */
  fire(): number;
}

export function manualTimer(): ManualTimer {
  let next = 0;
  const waiting = new Map<number, () => void>();
  return {
    set(fire) {
      next += 1;
      waiting.set(next, fire);
      return next;
    },
    clear(handle) {
      waiting.delete(handle as number);
    },
    pending: () => waiting.size,
    fire() {
      const due = [...waiting.values()];
      waiting.clear();
      for (const fire of due) fire();
      return due.length;
    },
  };
}
