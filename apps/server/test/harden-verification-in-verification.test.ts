import { describe, expect, it } from "vitest";
import type { MeasureRows } from "../src/harden/verification/measures";
import { inVerificationCount } from "../src/harden/verification/page";
import { at, vRun } from "./support/verification-fixtures";

/** The Verification page's "in verification" count (`docs/codeharden-verification-page.md`). */

const rows = (runs: MeasureRows["runs"]): MeasureRows => ({
  runs,
  checks: [],
  fixes: [],
  overrides: [],
  escapes: [],
  merges: [],
});

describe("inVerificationCount", () => {
  it("counts each pull request once, by its latest run, while that run hasn't ended", () => {
    const r = rows([
      // #1: an older run failed, the new head's run is running (in a fix round or not).
      vRun({ id: "a1", prNumber: 1, state: "failed", startedAt: at(0), finishedAt: at(5) }),
      vRun({ id: "a2", prNumber: 1, state: "running", startedAt: at(10) }),
      // #2: running then superseded by a passed run: not in verification.
      vRun({ id: "b1", prNumber: 2, state: "superseded", startedAt: at(0), finishedAt: at(3) }),
      vRun({ id: "b2", prNumber: 2, state: "passed", startedAt: at(3), finishedAt: at(9) }),
      // #3: running.
      vRun({ id: "c1", prNumber: 3, state: "running", startedAt: at(4) }),
      // #4: needs a person: ended, so not counted.
      vRun({ id: "d1", prNumber: 4, state: "needs_person", startedAt: at(1), finishedAt: at(2) }),
      // The factory's run and another project's don't count here.
      vRun({ id: "f1", prNumber: 5, state: "running", origin: "factory", startedAt: at(1) }),
      vRun({ id: "o1", prNumber: 6, state: "running", projectId: "p2", startedAt: at(1) }),
    ]);
    expect(inVerificationCount(r, "p1")).toBe(2);
    expect(inVerificationCount(r, "p2")).toBe(1);
    expect(inVerificationCount(rows([]), "p1")).toBe(0);
  });
});
