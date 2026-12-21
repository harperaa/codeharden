import { describe, expect, it } from "vitest";
import { daySpans, share } from "../src/harden/sandboxes/compute-days";

/**
 * The compute ledger's day split (`compute-days.ts`): a run's CPU and network figures are shared
 * out over the local days it ran on, in whole numbers that add up to what the provider reported.
 * A part that comes out negative books a negative cost on that day.
 */

const DAY = 86_400_000;
const sum = (parts: (number | null)[]) => parts.reduce<number>((a, p) => a + (p ?? 0), 0);

describe("share", () => {
  it("keeps null as null for every day", () => {
    expect(share(null, [1, 2, 3])).toEqual([null, null, null]);
  });

  it("books it all on the first day when no day has any weight", () => {
    expect(share(7, [0, 0, 0])).toEqual([7, 0, 0]);
  });

  it("splits by weight in whole numbers that add up to the total", () => {
    expect(share(100, [1, 1])).toEqual([50, 50]);
    expect(share(10, [1, 2, 7])).toEqual([1, 2, 7]);
    expect(share(10, [1, 1, 1])).toEqual([3, 4, 3]);
    expect(share(0, [DAY, DAY])).toEqual([0, 0]);
    expect(share(5, [3])).toEqual([5]);
  });

  it("never gives a day a negative share (rounding each part alone overbooked the last day)", () => {
    // Before the fix: [1, 1, -1] and [1, 1, 1, -1].
    expect(share(1, [1, 1, 0])).toEqual([1, 0, 0]);
    expect(share(2, [DAY, DAY, DAY, DAY])).toEqual([1, 0, 1, 0]);
    // A week-long sandbox with a small byte count.
    expect(share(5, Array(8).fill(DAY))).toEqual([1, 0, 1, 1, 0, 1, 0, 1]);
  });

  it("gives a day without weight nothing", () => {
    expect(share(9, [0, 3, 0, 6, 0])).toEqual([0, 3, 0, 6, 0]);
  });

  it("holds the invariants over many awkward splits", () => {
    for (let total = 0; total <= 40; total++) {
      for (let days = 1; days <= 12; days++) {
        for (const shape of ["even", "ramp", "edges"] as const) {
          const weights = Array.from({ length: days }, (_, i) =>
            shape === "even"
              ? DAY
              : shape === "ramp"
                ? (i + 1) * 1_000
                : i === 0 || i === days - 1
                  ? 7
                  : DAY,
          );
          const parts = share(total, weights);
          const label = `${total} over ${shape} ${days}`;
          expect(parts, label).toHaveLength(days);
          expect(sum(parts), label).toBe(total);
          for (const p of parts) {
            expect(Number.isInteger(p), label).toBe(true);
            expect(p ?? -1, label).toBeGreaterThanOrEqual(0);
          }
        }
      }
    }
  });
});

describe("daySpans", () => {
  const zone = "America/New_York";

  it("is one zero-length span on the start's day for an empty run", () => {
    const at = Date.parse("2026-03-10T15:00:00Z");
    expect(daySpans(at, at, zone)).toEqual([{ day: "2026-03-10", ms: 0 }]);
  });

  it("cuts at the zone's midnight, not UTC's", () => {
    // 22:00 to 02:00 local (EST, UTC-5).
    const start = Date.parse("2026-01-15T03:00:00Z");
    const end = Date.parse("2026-01-15T07:00:00Z");
    expect(daySpans(start, end, zone)).toEqual([
      { day: "2026-01-14", ms: 2 * 3_600_000 },
      { day: "2026-01-15", ms: 2 * 3_600_000 },
    ]);
  });

  it("books a 23-hour day across the spring change and a 25-hour one in autumn", () => {
    const spring = daySpans(
      Date.parse("2026-03-08T05:00:00Z"), // 00:00 EST on the 8th
      Date.parse("2026-03-09T04:00:00Z"), // 00:00 EDT on the 9th
      zone,
    );
    expect(spring).toEqual([{ day: "2026-03-08", ms: 23 * 3_600_000 }]);
    const autumn = daySpans(
      Date.parse("2026-11-01T04:00:00Z"), // 00:00 EDT on the 1st
      Date.parse("2026-11-02T06:00:00Z"), // 01:00 EST on the 2nd
      zone,
    );
    expect(autumn).toEqual([
      { day: "2026-11-01", ms: 25 * 3_600_000 },
      { day: "2026-11-02", ms: 3_600_000 },
    ]);
  });

  it("adds up to the run's length over many days, in a zone off the whole hour", () => {
    const start = Date.parse("2026-06-01T10:17:00Z");
    const end = start + 9 * DAY + 12_345;
    const spans = daySpans(start, end, "Asia/Kolkata");
    expect(spans).toHaveLength(10);
    expect(spans.reduce((a, s) => a + s.ms, 0)).toBe(end - start);
    expect(new Set(spans.map((s) => s.day)).size).toBe(10);
  });
});
