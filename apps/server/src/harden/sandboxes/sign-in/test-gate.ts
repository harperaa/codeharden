import { ServiceError } from "../../../services/errors";

/**
 * How often the Sandboxes page's sign-in test may run (review fixes 2, F7). Each test makes a
 * throwaway sandbox (paid on a cloud backend, a container on Docker), so it runs one at a time
 * per server, at most `SIGN_IN_TESTS_PER_WINDOW` starts in any `SIGN_IN_TEST_WINDOW_MS`. Starting
 * one is this computer only (the route), so another device can't loop it at all.
 */

export const SIGN_IN_TESTS_PER_WINDOW = 6;
export const SIGN_IN_TEST_WINDOW_MS = 10 * 60_000;

interface Gate {
  running: boolean;
  starts: number[];
}

const GATES = new WeakMap<object, Gate>();

/**
 * Claim the test for `owner` (the server's sandbox service) at `now`; the returned function
 * releases it. Refused with 409 while one runs or past the window's limit.
 */
export function claimSignInTest(owner: object, now: number): () => void {
  let gate = GATES.get(owner);
  if (!gate) {
    gate = { running: false, starts: [] };
    GATES.set(owner, gate);
  }
  if (gate.running) {
    throw new ServiceError(
      409,
      "sign_in_test_busy",
      "A sign-in test is already running; wait for it to finish",
    );
  }
  gate.starts = gate.starts.filter((at) => now - at < SIGN_IN_TEST_WINDOW_MS);
  if (gate.starts.length >= SIGN_IN_TESTS_PER_WINDOW) {
    const wait = Math.ceil((SIGN_IN_TEST_WINDOW_MS - (now - (gate.starts[0] as number))) / 60_000);
    throw new ServiceError(
      409,
      "sign_in_test_limit",
      `At most ${SIGN_IN_TESTS_PER_WINDOW} sign-in tests run in ${SIGN_IN_TEST_WINDOW_MS / 60_000} minutes, as each makes a sandbox; try again in about ${wait} minute${wait === 1 ? "" : "s"}`,
    );
  }
  gate.running = true;
  gate.starts.push(now);
  const held = gate;
  return () => {
    held.running = false;
  };
}
