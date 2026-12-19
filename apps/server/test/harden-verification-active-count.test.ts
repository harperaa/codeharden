import { describe, expect, it } from "vitest";
import { activeCount } from "../src/harden/verification/active-count";

/** The sidebar's Verification badge: pull requests whose latest run is still running. */

type Row = Parameters<typeof activeCount>[0][number];
const run = (projectId: string, prNumber: number, state: Row["state"]): Row => ({
  projectId,
  prNumber,
  state,
});
const both = new Set(["p1", "p2"]);

describe("the active count", () => {
  it("is 0 with no runs", () => {
    expect(activeCount([], both)).toBe(0);
  });

  it("counts a pull request with two running runs once", () => {
    expect(activeCount([run("p1", 7, "running"), run("p1", 7, "running")], both)).toBe(1);
  });

  it("doesn't count ended runs", () => {
    const ended = ["passed", "failed", "needs_person", "superseded", "abandoned", "error"] as const;
    expect(
      activeCount(
        ended.map((state, i) => run("p1", i + 1, state)),
        both,
      ),
    ).toBe(0);
  });

  it("reads only each pull request's latest run (oldest first)", () => {
    // #7 ended after an earlier run; #8 is running again after one that ended.
    const runs = [
      run("p1", 7, "running"),
      run("p1", 7, "passed"),
      run("p1", 8, "failed"),
      run("p1", 8, "running"),
    ];
    expect(activeCount(runs, both)).toBe(1);
  });

  it("keeps the same number in two projects apart", () => {
    expect(activeCount([run("p1", 7, "running"), run("p2", 7, "running")], both)).toBe(2);
  });

  it("leaves out a project that is gone", () => {
    expect(activeCount([run("p3", 7, "running")], both)).toBe(0);
  });

  it("leaves out the factory's own runs", () => {
    expect(activeCount([{ ...run("p1", 7, "running"), origin: "factory" }], both)).toBe(0);
    expect(activeCount([{ ...run("p1", 7, "running"), origin: "verification" }], both)).toBe(1);
  });
});
