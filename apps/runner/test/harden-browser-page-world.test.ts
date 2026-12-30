import type { BrowserContext } from "playwright-core";
import { expect, it } from "vitest";
import { openWorld } from "../src/browser/page-world";

/**
 * Playwright doesn't give the engines registered before to a browser it connects to, which is how
 * the desktop app's browser is reached: one shared by all contexts fails in every one but the first.
 */
it("gives every browser context an engine of its own", async () => {
  const [first, second] = [{}, {}] as [BrowserContext, BrowserContext];
  const engine = await openWorld(first);
  expect(await openWorld(first)).toBe(engine);
  expect(await openWorld(second)).not.toBe(engine);
});
