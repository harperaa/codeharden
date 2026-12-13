import { describe, expect, it } from "vitest";
import { runThisMonth } from "./support/month-run";

/**
 * The sandboxes' spending suites book "a run a little before now" to count in this month. CI once
 * ran them at 00:16 on the 1st, when "an hour ago" was last month and the month counted nothing.
 */
describe("runThisMonth", () => {
  const MIN = 60_000;

  it("keeps a run inside this month in a month's first minutes", () => {
    const now = new Date(2026, 11, 1, 0, 16).getTime();
    const run = runThisMonth(now, 60 * MIN, 30 * MIN);
    expect(run.startedAt).toBe(new Date(2026, 11, 1, 0, 0).getTime());
    expect(run.endedAt).toBe(run.startedAt + 16 * MIN);
    expect(run.endedAt).toBeLessThanOrEqual(now);
  });

  it("books it as asked anywhere else in the month", () => {
    const now = new Date(2026, 10, 15, 9, 0).getTime();
    expect(runThisMonth(now, 2 * MIN, MIN)).toEqual({
      startedAt: now - 2 * MIN,
      endedAt: now - MIN,
    });
  });
});
