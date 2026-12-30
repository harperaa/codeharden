import { describe, expect, it } from "vitest";
import {
  NAVIGATION_MAX_MS,
  type PageActivity,
  QUIET_MS,
  SETTLE_MAX_MS,
  waitUntilSettled,
} from "../src/browser/settle";

/** A page on a clock of its own: requests and navigations that end at set times. */
function page(script: { requests?: number[]; navigation?: number; dialogAt?: number } = {}) {
  let now = 0;
  const moves = [...(script.requests ?? []), script.navigation ?? 0].filter((t) => t > 0);
  const last = () => Math.max(Number.NEGATIVE_INFINITY, ...moves.filter((t) => t <= now));
  const activity: PageActivity = {
    interrupted: () => script.dialogAt !== undefined && now >= script.dialogAt,
    navigating: () => (script.navigation ?? 0) > now,
    openRequests: () => (script.requests ?? []).filter((t) => t > now).length,
    networkQuietFor: () => now - last(),
    domQuiet: async (maxMs) => {
      now += Math.min(QUIET_MS, maxMs);
    },
    progress: async (maxMs) => {
      const next = Math.min(...moves.filter((t) => t > now));
      now = Math.min(next, now + maxMs);
    },
  };
  return { settled: () => waitUntilSettled(activity, () => now), time: () => now };
}

describe("waiting for a page to settle", () => {
  it("takes one quiet moment when an action starts nothing", async () => {
    const p = page();
    expect(await p.settled()).toBe(true);
    expect(p.time()).toBe(QUIET_MS);
  });

  it("waits for the action's requests, then for what their answers change", async () => {
    const p = page({ requests: [400, 700] });
    expect(await p.settled()).toBe(true);
    expect(p.time()).toBe(700 + QUIET_MS);
  });

  it("gives up on a request that is never answered, and says so", async () => {
    const p = page({ requests: [Number.POSITIVE_INFINITY] });
    expect(await p.settled()).toBe(false);
    expect(p.time()).toBe(SETTLE_MAX_MS);
  });

  it("gives a navigation longer, up to its own cap", async () => {
    const slow = page({ navigation: 6_000 });
    expect(await slow.settled()).toBe(true);
    expect(slow.time()).toBe(6_000 + QUIET_MS);
    const stuck = page({ navigation: 60_000 });
    expect(await stuck.settled()).toBe(false);
    expect(stuck.time()).toBe(NAVIGATION_MAX_MS);
  });

  it("stops at once when a dialog pauses the page", async () => {
    const p = page({ requests: [2_000], dialogAt: 100 });
    expect(await p.settled()).toBe(true);
    expect(p.time()).toBe(QUIET_MS);
  });
});
