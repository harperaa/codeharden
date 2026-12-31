import { afterAll, beforeAll } from "vitest";
import { askAboutCodedenHomeInTests } from "../../src/harden/home-refusal";
import { askAboutRunTimePathsInTests } from "../../src/harden/run-time-paths";

/**
 * CodeHarden refuses CodeDen's own home at every level (`src/harden/home-refusal.ts`). A file of
 * upstream's tests that checks the asks beneath that refusal calls this once, at its top: the
 * file's tests see upstream's asks, and the refusal is back on after them.
 */
export function askAboutCodedenHomeInThisFile(): void {
  beforeAll(() => askAboutCodedenHomeInTests(true));
  afterAll(() => askAboutCodedenHomeInTests(false));
}

/**
 * CodeHarden asks only at Auto about a change to a place only known when the command runs, unless
 * the command points at a guarded place (`src/harden/run-time-paths.ts`). A file whose tests check
 * which commands count as such a change calls this once, at its top: they see upstream's asks.
 */
export function askAboutRunTimePathsInThisFile(): void {
  beforeAll(() => askAboutRunTimePathsInTests(true));
  afterAll(() => askAboutRunTimePathsInTests(false));
}
