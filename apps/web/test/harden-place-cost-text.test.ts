import type { HardenSessionPlace } from "@codeden/contracts";
import { describe, expect, it } from "vitest";
import { lineParts } from "@/components/harden/sandboxes/compute-section";
import { chipText, costText, costTitle } from "@/components/harden/sandboxes/place-text";

/**
 * The session header's compute figure (the owner's first Vercel session read the token chip's
 * $0.19 as compute): compute is in the place chip, marked "≈" and named compute, apart from the
 * model's tokens, in each state of its sandbox.
 */

const PLACE: HardenSessionPlace = {
  sessionId: "s1",
  backend: "vercel-sandbox",
  label: "Vercel Sandbox",
  where: "cloud",
  status: "placed",
  sandbox: "ch-a992737e-41073d",
  state: "running",
  region: "iad1",
  sizeLabel: "2 vCPU · 4 GB",
  runStartedAt: "2026-12-01T23:05:22.000Z",
  runExpiresAt: null,
  costUsd: 0.0123,
  costSource: "estimated",
};

const NOW = Date.parse("2026-12-01T23:10:00.000Z");

describe("the place chip's compute figure", () => {
  it("while the sandbox runs: an estimate so far, with a third digit below a dime", () => {
    expect(costText(PLACE)).toBe("≈ $0.012 compute so far");
    expect(chipText(PLACE, NOW)).toBe("Vercel Sandbox · iad1 · ≈ $0.012 compute so far");
  });

  it("once it stopped: the booked figure, not 'so far'", () => {
    const stopped = { ...PLACE, state: "stopped" as const };
    expect(chipText(stopped, NOW)).toBe("Vercel Sandbox · iad1 · ≈ $0.012 compute");
  });

  it("after its sandbox is gone: still the booked figure", () => {
    const gone = { ...PLACE, status: "gone" as const, state: null, region: null };
    expect(chipText(gone, NOW)).toBe("Vercel Sandbox · ≈ $0.012 compute");
  });

  it("with nothing booked yet: no figure in the chip, and the tooltip says so", () => {
    const unknown = { ...PLACE, costUsd: null, costSource: null };
    expect(costText(unknown)).toBeNull();
    expect(chipText(unknown, NOW)).toBe("Vercel Sandbox · iad1");
    expect(costTitle(unknown)).toBe(
      "Compute cost: nothing booked yet. Model tokens are counted separately, in the usage chip beside it.",
    );
  });

  it("dollars the provider reported carry no '≈'; dimes and up keep two digits", () => {
    expect(costText({ ...PLACE, costUsd: 0.31, costSource: "reported", state: "stopped" })).toBe(
      "$0.31 compute",
    );
  });

  it("the tooltip says what the figure is, what it includes, and that tokens are apart", () => {
    const title = costTitle({ ...PLACE, transferUsd: 0.026, storageUsd: 0.0058 });
    expect(title).toBe(
      "Sandbox compute $0.012: an estimate from its run time, CPU and memory at the price table's list prices, including $0.026 data transfer and $0.006 snapshot storage of its kept disk. Model tokens are counted separately, in the usage chip beside it.",
    );
  });
});

describe("a compute line's parts", () => {
  const line = { key: "k", label: "L", runs: 1, wallMs: 60_000, costUsd: 0.15, live: false };

  it("names data transfer and storage, and why transfer may be counted", () => {
    expect(lineParts(line)).toBeNull();
    expect(lineParts({ ...line, transferUsd: 0.147 })).toMatch(
      /^Includes ≈ \$0\.15 data transfer\. Data transfer is counted at the region's rate unless/,
    );
    expect(lineParts({ ...line, storageUsd: 0.005 })).toMatch(
      /^Includes ≈ \$0\.0+5 snapshot storage$/,
    );
  });
});
