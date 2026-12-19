import type { VerificationRecord } from "@codeden/contracts";
import { describe, expect, it } from "vitest";
import {
  computeMeasures,
  type MeasureRows,
  measureRowsOf,
  percentile,
  ratio,
} from "../src/harden/verification/measures";
import { at, vCheck, vEscape, vFix, vOverride, vRun } from "./support/verification-fixtures";

/**
 * Verification phase 1: the measures of `docs/codeharden-verification-design.md` §3.3, each
 * against figures worked out by hand from the fixture below, and each with an empty denominator.
 *
 * Window: [T0, T0 + 7 days). Pull requests:
 * - A (#1): passes first time (0 → 30 min), merged at +40.
 * - B (#2): b1 fails CI and review (superseded), one fix round, b2 passes at +120 with the review
 *   reused and CI flaky; merged at +130.
 * - C (#3): stopped by size, two fix rounds, ends needs_person at +200.
 * - D (p2 #1): still running; CI failed.
 * - E (#4): passed the day before the window, merged inside it.
 */
const W = { from: at(0), to: at(7 * 24 * 60) };
const M = 60_000;
const sha = (c: string) => c.repeat(40);

const fixture = (): MeasureRows => ({
  runs: [
    vRun({ id: "a1", prNumber: 1, state: "passed", startedAt: at(0), finishedAt: at(30) }),
    vRun({
      id: "b1",
      prNumber: 2,
      headSha: sha("b"),
      state: "superseded",
      startedAt: at(5),
      finishedAt: at(50),
    }),
    vRun({
      id: "b2",
      prNumber: 2,
      headSha: sha("d"),
      state: "passed",
      startedAt: at(60),
      finishedAt: at(120),
    }),
    vRun({
      id: "c1",
      prNumber: 3,
      headSha: sha("c"),
      state: "needs_person",
      startedAt: at(10),
      finishedAt: at(200),
    }),
    vRun({ id: "d1", projectId: "p2", prNumber: 1, headSha: sha("e"), startedAt: at(300) }),
    vRun({
      id: "e1",
      prNumber: 4,
      headSha: sha("f"),
      state: "passed",
      startedAt: at(-2880),
      finishedAt: at(-1440),
    }),
  ],
  checks: [
    vCheck({ id: "a-ci", runId: "a1", prNumber: 1, finishedAt: at(10), durationMs: 10 * M }),
    vCheck({
      id: "a-rv",
      runId: "a1",
      prNumber: 1,
      check: "review",
      stage: 2,
      finishedAt: at(20),
      durationMs: 20 * M,
      costUsd: 1,
    }),
    vCheck({
      id: "b-ci",
      runId: "b1",
      prNumber: 2,
      headSha: sha("b"),
      state: "fail",
      cause: "test_failure",
      finishedAt: at(15),
      durationMs: 10 * M,
    }),
    vCheck({
      id: "b-ci2",
      runId: "b1",
      prNumber: 2,
      headSha: sha("b"),
      state: "fail",
      cause: "test_failure",
      finishedAt: at(16),
      durationMs: 10 * M,
    }),
    vCheck({
      id: "b-rv",
      runId: "b1",
      prNumber: 2,
      headSha: sha("b"),
      check: "review",
      stage: 2,
      state: "fail",
      cause: "criterion_unmet",
      finishedAt: at(20),
      durationMs: 15 * M,
      costUsd: 0.8,
    }),
    vCheck({
      id: "b2-ci",
      runId: "b2",
      prNumber: 2,
      headSha: sha("d"),
      finishedAt: at(100),
      durationMs: 30 * M,
      flaky: true,
      flakyItems: ["x.test.ts"],
    }),
    vCheck({
      id: "b2-rv",
      runId: "b2",
      prNumber: 2,
      headSha: sha("d"),
      check: "review",
      stage: 2,
      finishedAt: at(61),
      durationMs: 0,
      reused: { fromRunId: "b1", inputKey: "k" },
    }),
    vCheck({
      id: "c-size",
      runId: "c1",
      prNumber: 3,
      headSha: sha("c"),
      check: "size",
      stage: 0,
      state: "fail",
      cause: "oversize",
      finishedAt: at(11),
      durationMs: 0,
    }),
    vCheck({
      id: "d-ci",
      runId: "d1",
      projectId: "p2",
      prNumber: 1,
      headSha: sha("e"),
      state: "fail",
      cause: "type_error",
      finishedAt: at(310),
      durationMs: 10 * M,
    }),
  ],
  fixes: [
    vFix({ id: "f1", runId: "b1", prNumber: 2, costUsd: 0.2 }),
    vFix({ id: "f2", runId: "c1", prNumber: 3, round: 1 }),
    vFix({ id: "f3", runId: "c1", prNumber: 3, round: 2 }),
  ],
  overrides: [
    vOverride({ id: "o1", prNumber: 3, kind: "accept", at: at(600) }),
    vOverride({ id: "o2", prNumber: 1, kind: "acknowledge", at: at(40) }),
    vOverride({ id: "o3", prNumber: 9, kind: "merged_unverified", at: at(-60) }),
  ],
  escapes: [
    vEscape({ id: "x1", prNumber: 1, shouldHaveCaught: "review" }),
    vEscape({ id: "x2", prNumber: 3, shouldHaveCaught: "ci" }),
  ],
  merges: [
    { projectId: "p1", prNumber: 1, at: at(40) },
    { projectId: "p1", prNumber: 2, at: at(130) },
    { projectId: "p1", prNumber: 4, at: at(500) },
  ],
});

const empty: MeasureRows = {
  runs: [],
  checks: [],
  fixes: [],
  overrides: [],
  escapes: [],
  merges: [],
};

describe("helpers", () => {
  it("percentile is nearest-rank and null with no values", () => {
    expect(percentile([], 0.5)).toBeNull();
    expect(percentile([5], 0.9)).toBe(5);
    expect(percentile([4, 1, 3, 2], 0.5)).toBe(2);
    expect(percentile([1, 2, 3, 4, 5, 6, 7, 8, 9, 10], 0.9)).toBe(9);
  });
  it("ratio is null over 0", () => {
    expect(ratio(0, 0)).toBeNull();
    expect(ratio(1, 4)).toBe(0.25);
  });
});

describe("measures on the fixture", () => {
  const m = computeMeasures(fixture(), W);

  it("finished and verified pull requests", () => {
    // A, B, C ended in the window; E merged in it. Verified: A and B (E's pass was before).
    expect(m.finishedPrs).toBe(4);
    expect(m.verifiedPrs).toBe(2);
  });

  it("first-pass rate", () => {
    // A and E passed on their first run with no fix round; B and C didn't.
    expect(m.firstPassRate).toBe(0.5);
  });

  it("time to verified and time to first feedback", () => {
    // A: 30 min; B: b2's end (+120) − b1's start (+5) = 115 min.
    expect(m.timeToVerified).toEqual({ medianMs: 30 * M, p90Ms: 115 * M });
    // b1: +15 − +5 = 10; c1: +11 − +10 = 1; d1: +310 − +300 = 10 → median 10.
    expect(m.timeToFirstFeedbackMs).toBe(10 * M);
  });

  it("cost per verified pull request", () => {
    // Finished PRs' runs and rounds: 1 + 0.8 + 0.2 = 2.0, over 2 verified.
    expect(m.costPerVerifiedUsd).toBe(1);
  });

  it("fix rounds", () => {
    // A 0, B 1, C 2 (limit, not passed), E 0.
    expect(m.fixRounds).toEqual({ mean: 0.75, zero: 2, one: 1, twoOrMore: 0, limitReached: 1 });
    expect(computeMeasures(fixture(), { ...W, fixLimit: 3 }).fixRounds).toEqual({
      mean: 0.75,
      zero: 2,
      one: 1,
      twoOrMore: 1,
      limitReached: 0,
    });
  });

  it("doesn't count an update after another merge as a fix round (phase 4b)", () => {
    const rows = fixture();
    rows.fixes.push(
      vFix({
        id: "u1",
        runId: "a1",
        prNumber: 1,
        round: null,
        kind: "update",
        failures: [],
        turnedGreen: [],
        update: { mergedPr: 4, mergeSha: sha("m"), base: "main", fromHead: sha("a"), attempt: 1 },
      }),
    );
    const out = computeMeasures(rows, W);
    expect(out.firstPassRate).toBe(m.firstPassRate);
    expect(out.fixRounds).toEqual(m.fixRounds);
  });

  it("failures by check and by cause, one per check per head", () => {
    expect(m.failuresByCheck).toEqual({ ci: 2, review: 1, size: 1 });
    expect(m.failuresByCause).toEqual({
      test_failure: 1,
      criterion_unmet: 1,
      oversize: 1,
      type_error: 1,
    });
  });

  it("reuse rate", () => {
    // Reviews: a1, b1 executed; b2 reused → 1 of 3.
    expect(m.reuseRate).toBeCloseTo(1 / 3, 10);
  });

  it("flaky rate", () => {
    // Executed CI results: a, b, b (retry), b2 (flaky), d → 1 of 5.
    expect(m.flakyRate).toBe(0.2);
  });

  it("overrides in the window", () => {
    expect(m.overrides).toEqual({ accept: 1, acknowledge: 1, merged_unverified: 0 });
  });

  it("escapes against pull requests merged in the window", () => {
    // Merged: A, B, E, each with a passed run. Escapes: x1 (A); x2 is against C, not merged.
    expect(m.escapes).toEqual({ count: 1, verifiedMerges: 3, rate: 1 / 3, byCheck: { review: 1 } });
  });

  it("slowest checks, p50 and p90 of executed results", () => {
    expect(m.slowestChecks).toEqual([
      { check: "ci", results: 5, p50Ms: 10 * M, p90Ms: 30 * M },
      { check: "review", results: 2, p50Ms: 15 * M, p90Ms: 20 * M },
      { check: "size", results: 1, p50Ms: 0, p90Ms: 0 },
    ]);
  });
});

describe("empty denominators are null, never 0", () => {
  const m = computeMeasures(empty, W);

  it("with no rows at all", () => {
    expect(m).toEqual({
      finishedPrs: 0,
      verifiedPrs: 0,
      firstPassRate: null,
      timeToVerified: { medianMs: null, p90Ms: null },
      timeToFirstFeedbackMs: null,
      costPerVerifiedUsd: null,
      fixRounds: { mean: null, zero: 0, one: 0, twoOrMore: 0, limitReached: 0 },
      failuresByCheck: {},
      failuresByCause: {},
      reuseRate: null,
      flakyRate: null,
      overrides: { accept: 0, acknowledge: 0, merged_unverified: 0 },
      escapes: { count: 0, verifiedMerges: 0, rate: null, byCheck: {} },
      slowestChecks: [],
    });
  });

  it("cost per verified is null when PRs finished but none was verified", () => {
    const rows = fixture();
    rows.runs = rows.runs.filter((r) => r.id === "c1");
    const out = computeMeasures(rows, W);
    expect(out.finishedPrs).toBe(1);
    expect(out.costPerVerifiedUsd).toBeNull();
    expect(out.timeToVerified).toEqual({ medianMs: null, p90Ms: null });
    expect(out.firstPassRate).toBe(0);
  });

  it("reuse and flaky rates are null with no eligible result", () => {
    const rows = fixture();
    rows.checks = rows.checks.filter((c) => c.check === "size");
    const out = computeMeasures(rows, W);
    expect(out.reuseRate).toBeNull();
    expect(out.flakyRate).toBeNull();
  });

  it("the escape rate is null with no verified merge", () => {
    const rows = fixture();
    rows.merges = [];
    expect(computeMeasures(rows, W).escapes).toEqual({
      count: 0,
      verifiedMerges: 0,
      rate: null,
      byCheck: {},
    });
  });

  it("nothing outside the window counts", () => {
    const later = computeMeasures(fixture(), { from: at(-100_000), to: at(-90_000) });
    expect(later.finishedPrs).toBe(0);
    expect(later.failuresByCheck).toEqual({});
    expect(later.slowestChecks).toEqual([]);
  });
});

describe("measureRowsOf", () => {
  it("folds records into the rows the measures read", () => {
    const rows = fixture();
    const rec = (seq: number, kind: VerificationRecord["kind"], payload: unknown) =>
      ({ seq, at: at(seq), projectId: "p1", kind, payload }) as VerificationRecord;
    const b1 = rows.runs.find((r) => r.id === "b1");
    const f1 = rows.fixes.find((f) => f.id === "f1");
    if (!b1 || !f1) throw new Error("fixture");
    const records = [
      rec(1, "run.started", { ...b1, state: "running", finishedAt: null }),
      rec(2, "fix.started", { ...f1, finishedAt: null, outcome: null }),
      rec(3, "check.finished", rows.checks[2]),
      rec(4, "fix.finished", f1),
      rec(5, "run.finished", b1),
      rec(6, "override.recorded", rows.overrides[0]),
      rec(7, "escape.recorded", rows.escapes[0]),
      rec(8, "mode.changed", { mode: true, by: "person" }),
    ];
    const out = measureRowsOf(records.reverse(), rows.merges);
    expect(out).toEqual({
      runs: [b1],
      checks: [rows.checks[2]],
      fixes: [f1],
      overrides: [rows.overrides[0]],
      escapes: [rows.escapes[0]],
      merges: rows.merges,
    });
  });
});
