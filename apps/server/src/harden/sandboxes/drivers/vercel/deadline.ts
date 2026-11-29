/** How long one call to Vercel's API may take before the driver gives up on it. */
export const CALL_DEADLINE_MS = 60_000;

/** A call that ran past its deadline. Its request may still finish at Vercel; nothing waits for it. */
export class DeadlineError extends Error {
  readonly code = "deadline";
  constructor(what: string, ms: number) {
    super(`${what} didn't answer within ${Math.round(ms / 1000)} s`);
  }
}

/**
 * `promise`, or a `DeadlineError` once `ms` pass. The timer is cleared as soon as the promise
 * settles and never keeps the process alive, so a call that answers costs nothing here.
 */
export function deadline<T>(promise: Promise<T>, what: string, ms = CALL_DEADLINE_MS): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  const late = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new DeadlineError(what, ms)), ms);
    timer.unref?.();
  });
  return Promise.race([promise, late]).finally(() => clearTimeout(timer));
}
