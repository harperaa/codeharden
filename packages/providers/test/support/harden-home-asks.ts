import { afterAll, beforeAll } from "vitest";
import { askAboutCodedenHomeInTests } from "../../src/harden/home-refusal";

/**
 * CodeHarden refuses CodeDen's own home at every level (`src/harden/home-refusal.ts`). A file of
 * upstream's tests that checks the asks beneath that refusal calls this once, at its top: the
 * file's tests see upstream's asks, and the refusal is back on after them.
 */
export function askAboutCodedenHomeInThisFile(): void {
  beforeAll(() => askAboutCodedenHomeInTests(true));
  afterAll(() => askAboutCodedenHomeInTests(false));
}
