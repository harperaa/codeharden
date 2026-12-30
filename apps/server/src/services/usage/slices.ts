/**
 * Long jobs over many ledger rows (§12.6), written as generators that `yield` often. A report
 * can read hundreds of thousands of turns on the server's one thread, and "Stop now" has to get
 * through meanwhile, so `inSlices` lets other work run every few milliseconds.
 */
export type Job<T> = Generator<void, T>;

/** How long a job may hold the server at a time. */
const SLICE_MS = 5;
/** Rows between two points where a job can be interrupted. */
const STEP = 250;

/** Run a job a slice at a time. */
export async function inSlices<T>(job: Job<T>): Promise<T> {
  for (;;) {
    const until = performance.now() + SLICE_MS;
    do {
      const step = job.next();
      if (step.done) return step.value;
    } while (performance.now() < until);
    await new Promise((resolve) => setImmediate(resolve));
  }
}

/** Run a job at once, for a few rows. */
export function atOnce<T>(job: Job<T>): T {
  for (;;) {
    const step = job.next();
    if (step.done) return step.value;
  }
}

/** Go through rows as part of a job. */
export function* each<T>(rows: readonly T[], visit: (row: T) => void): Job<void> {
  for (let i = 0; i < rows.length; i++) {
    visit(rows[i] as T);
    if (i % STEP === STEP - 1) yield;
  }
}
