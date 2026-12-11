import { describe, expect, it } from "vitest";
import type { MeasureRows } from "../src/harden/verification/measures";
import { buildPage, type PageProject } from "../src/harden/verification/page";
import { at, T0, vRun } from "./support/verification-fixtures";

/**
 * The Verification page's per-project "in verification" count (`docs/codeharden-verification-page.md`),
 * the sidebar badge's `activeCount` for one project (its own cases are in
 * `harden-verification-active-count.test.ts`).
 */

const rows = (runs: MeasureRows["runs"]): MeasureRows => ({
  runs,
  checks: [],
  fixes: [],
  overrides: [],
  escapes: [],
  merges: [],
});

const project = (id: string): PageProject => ({
  id,
  mode: true,
  active: true,
  openPrs: new Set(),
  fixLimit: 2,
});

describe("the page's in-verification count", () => {
  it("counts each project's pull requests whose latest run is still running", () => {
    // Oldest first, as the record's rows come.
    const page = buildPage({
      days: 7,
      now: new Date(T0),
      record: null,
      projects: [project("p1"), project("p2")],
      rows: rows([
        vRun({ id: "a1", prNumber: 1, state: "failed", startedAt: at(0), finishedAt: at(5) }),
        vRun({ id: "b1", prNumber: 2, state: "running", startedAt: at(1) }),
        vRun({ id: "c1", prNumber: 3, state: "passed", startedAt: at(2), finishedAt: at(3) }),
        vRun({ id: "f1", prNumber: 4, state: "running", origin: "factory", startedAt: at(3) }),
        vRun({ id: "a2", prNumber: 1, state: "running", startedAt: at(10) }),
        vRun({ id: "o1", prNumber: 6, state: "running", projectId: "p2", startedAt: at(4) }),
      ]),
    });
    const by = Object.fromEntries(page.projects.map((p) => [p.projectId, p.inVerification]));
    expect(by).toEqual({ p1: 2, p2: 1 });
  });
});
