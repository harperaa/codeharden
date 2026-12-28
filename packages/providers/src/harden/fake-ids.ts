import { randomInt } from "node:crypto";

/**
 * Where a Fake session's id counter starts (`FakeSession`, whose turn and item ids are
 * `<kind>-<n>`). A new session counts from 1, as before. A resumed one is a new process (a runner
 * restart, a woken or rolled-over sandbox) that would count from 1 again and reuse the earlier
 * turns' ids: it starts at a random point far past them instead, so its turns and items get ids
 * of their own.
 */
export function fakeCounterStart(resumeToken: string | undefined): number {
  return resumeToken ? randomInt(1_000_000, 2 ** 40) : 0;
}
