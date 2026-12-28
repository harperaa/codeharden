import type { VerificationProcessEvent, VerificationRecord } from "@codeden/contracts";
import { describe, expect, it } from "vitest";
import { fixesNamed, isRevertTitle } from "../src/harden/verification/fix-forward";
import {
  latestEscapes,
  type MeasureRows,
  measureRowsOf,
} from "../src/harden/verification/measures";
import {
  caughtBeforeOf,
  ciDocsOnlyOf,
  classesOf,
  originsOf,
  processOf,
  waitingOf,
} from "../src/harden/verification/measures-process";
import { pushDocsOnly } from "../src/harden/verification/rules";
import { at, vCheck, vEscape, vRun } from "./support/verification-fixtures";

/**
 * Verification phase 3b's measures (design §3.3: waiting, process, caught before the pull
 * request, CI on docs-only pushes, per class and per origin) and the fix-forward reading, each
 * against figures worked out by hand, and each with an empty denominator.
 */

const W = { from: at(0), to: at(7 * 24 * 60) };
const M = 60_000;
const sha = (c: string) => c.repeat(40);
const empty = (): MeasureRows => ({
  runs: [],
  checks: [],
  fixes: [],
  overrides: [],
  escapes: [],
  merges: [],
});

function proc(over: Partial<VerificationProcessEvent>): VerificationProcessEvent {
  return {
    id: "p-1",
    projectId: "p1",
    cause: "approval_wait",
    sessionId: "s1",
    prNumber: 1,
    factoryItemId: null,
    commandClass: "git",
    action: "command",
    reason: null,
    waitedMs: M,
    startedAt: at(1),
    endedAt: at(2),
    sourceSeq: 1,
    ...over,
  };
}

describe("waiting", () => {
  it("times needs-person waits, verified to merge, and approvals by class", () => {
    const rows: MeasureRows = {
      ...empty(),
      runs: [
        // #1 needs a person at +10, a new run at +40: 30 minutes waiting.
        vRun({ id: "a1", state: "needs_person", startedAt: at(0), finishedAt: at(10) }),
        vRun({
          id: "a2",
          headSha: sha("b"),
          state: "passed",
          startedAt: at(40),
          finishedAt: at(50),
        }),
        // #2 passed at +20, merged at +80.
        vRun({ id: "b1", prNumber: 2, state: "passed", startedAt: at(0), finishedAt: at(20) }),
      ],
      merges: [
        { projectId: "p1", prNumber: 1, at: at(55) },
        { projectId: "p1", prNumber: 2, at: at(80) },
      ],
    };
    const process = [
      proc({ id: "x1", commandClass: "git", waitedMs: 2 * M }),
      proc({ id: "x2", commandClass: "compound", waitedMs: 4 * M }),
      proc({ id: "x3", commandClass: null, waitedMs: 6 * M }),
      proc({ id: "x4", cause: "stopped_resumed", commandClass: null, waitedMs: 60 * M }),
      // Outside the window: not counted.
      proc({ id: "x5", endedAt: at(-10), startedAt: at(-20) }),
    ];
    const w = waitingOf(rows, process, W);
    expect(w.needsPerson).toEqual({ count: 1, medianMs: 30 * M, p90Ms: 30 * M });
    expect(w.verifiedToMerge.count).toBe(2);
    expect(w.verifiedToMerge.medianMs).toBe(5 * M);
    expect(w.approvals).toEqual({
      count: 3,
      totalMs: 12 * M,
      medianMs: 4 * M,
      byClass: {
        git: { count: 1, totalMs: 2 * M },
        compound: { count: 1, totalMs: 4 * M },
        other: { count: 1, totalMs: 6 * M },
      },
    });
    expect(processOf(process, W)).toEqual([
      { cause: "stopped_resumed", count: 1, waitedMs: 60 * M },
      { cause: "approval_wait", count: 3, waitedMs: 12 * M },
    ]);
  });

  it("gives nulls, not zeros, with nothing to measure", () => {
    const w = waitingOf(empty(), [], W);
    expect(w.needsPerson).toEqual({ count: 0, medianMs: null, p90Ms: null });
    expect(w.approvals.medianMs).toBeNull();
    expect(processOf([], W)).toEqual([]);
    expect(caughtBeforeOf([], empty(), W)).toEqual({ failed: 0, caught: 0, rate: null });
    expect(ciDocsOnlyOf(empty(), W)).toEqual({
      headsWithCi: 0,
      docsOnlyWithCi: 0,
      rate: null,
      ciMs: 0,
    });
    expect(classesOf(empty(), W)).toEqual([]);
    expect(originsOf(empty(), W)).toEqual([]);
  });
});

describe("caught before the pull request", () => {
  it("counts a failed preflight whose pull request opened without that failure", () => {
    const pre = (id: string, session: string, state: "pass" | "fail") => ({
      run: vRun({
        id,
        trigger: "preflight",
        requestedBy: { kind: "agent", sessionId: session } as never,
        prSession: { sessionId: session, startedBy: "user" },
        startedAt: at(0),
      }),
      checks: [vCheck({ id: `${id}-c`, runId: id, check: "size", stage: 0, state })],
    });
    const rows: MeasureRows = {
      ...empty(),
      runs: [
        vRun({ id: "r1", prSession: { sessionId: "s1", startedBy: "user" }, startedAt: at(10) }),
        vRun({
          id: "r2",
          prNumber: 2,
          prSession: { sessionId: "s2", startedBy: "user" },
          startedAt: at(10),
        }),
      ],
      checks: [
        vCheck({ id: "k1", runId: "r1", check: "size", stage: 0, state: "pass" }),
        vCheck({ id: "k2", runId: "r2", prNumber: 2, check: "size", stage: 0, state: "fail" }),
      ],
    };
    const preflights = [pre("f1", "s1", "fail"), pre("f2", "s2", "fail"), pre("f3", "s3", "pass")];
    expect(caughtBeforeOf(preflights, rows, W)).toEqual({ failed: 2, caught: 1, rate: 0.5 });
  });
});

describe("CI on docs-only pushes", () => {
  it("counts heads with CI, and the docs-only ones with their CI time", () => {
    const rows: MeasureRows = {
      ...empty(),
      runs: [
        vRun({ id: "r1", startedAt: at(0), pushDocsOnly: null }),
        vRun({ id: "r2", headSha: sha("b"), startedAt: at(10), pushDocsOnly: true }),
        vRun({ id: "r3", headSha: sha("d"), startedAt: at(20), pushDocsOnly: false }),
      ],
      checks: [
        vCheck({ id: "c1", runId: "r1" }),
        vCheck({ id: "c2", runId: "r2", durationMs: 7 * M }),
        vCheck({ id: "c3", runId: "r3" }),
        // A reused CI result isn't CI that ran.
        vCheck({ id: "c4", runId: "r2", reused: { runId: "r1", checkId: "c1" } as never }),
      ],
    };
    expect(ciDocsOnlyOf(rows, W)).toEqual({
      headsWithCi: 3,
      docsOnlyWithCi: 1,
      rate: 1 / 3,
      ciMs: 7 * M,
    });
  });

  it("reads a push as docs-only when every path is documentation", () => {
    expect(pushDocsOnly(["docs/a.md", "README.md"])).toBe(true);
    expect(pushDocsOnly(["docs/a.md", "src/a.ts"])).toBe(false);
    expect(pushDocsOnly([])).toBeNull();
  });
});

describe("per class and per origin", () => {
  it("splits finished pull requests by the latest run's class and by origin", () => {
    const rows: MeasureRows = {
      ...empty(),
      runs: [
        vRun({ id: "a", changeClass: "small", state: "passed", finishedAt: at(10) }),
        vRun({
          id: "b",
          prNumber: 2,
          changeClass: "sensitive",
          state: "failed",
          finishedAt: at(10),
        }),
        vRun({
          id: "c",
          prNumber: 3,
          origin: "factory",
          trigger: "factory",
          requestedBy: { kind: "factory" },
          state: "passed",
          finishedAt: at(10),
        }),
      ],
    };
    const classes = classesOf(rows, W);
    expect(classes.map((c) => [c.changeClass, c.finishedPrs, c.firstPassRate])).toEqual([
      ["small", 1, 1],
      ["sensitive", 1, 0],
    ]);
    expect(originsOf(rows, W).map((o) => [o.origin, o.finishedPrs])).toEqual([
      ["factory", 1],
      ["verification", 2],
    ]);
  });
});

describe("fix-forward escapes", () => {
  it("reads the pull requests a description says it fixes", () => {
    expect(fixesNamed("Fixes #12. Also fixes: #13 and fix for #14")).toEqual([12, 13, 14]);
    expect(fixesNamed("Fixes #12, fixes #12")).toEqual([12]);
    expect(fixesNamed("Prefixes #12 and see #13")).toEqual([]);
    expect(isRevertTitle('Revert "Add a counter"')).toBe(true);
    expect(isRevertTitle("Reverting the counter's colour")).toBe(false);
  });

  it("counts a candidate only once confirmed, and never a dismissed one", () => {
    const record = (kind: string, payload: unknown, seq: number) =>
      ({ seq, projectId: "p1", kind, at: at(seq), payload }) as VerificationRecord;
    const candidate = vEscape({ id: "e1", source: "fix_forward", state: "candidate", ref: 20 });
    const other = vEscape({ id: "e2", source: "fix_forward", state: "candidate", ref: 21 });
    const records = [record("escape.recorded", candidate, 1), record("escape.recorded", other, 2)];
    expect(measureRowsOf(records).escapes).toEqual([]);
    const confirmed = { ...candidate, state: "confirmed" };
    const dismissed = { ...other, state: "dismissed", dismissedReason: "A follow-up" };
    const decided = [
      ...records,
      record("escape.changed", confirmed, 3),
      record("escape.changed", dismissed, 4),
    ];
    expect(latestEscapes(decided).map((e) => [e.id, e.state])).toEqual([
      ["e1", "confirmed"],
      ["e2", "dismissed"],
    ]);
    expect(measureRowsOf(decided).escapes.map((e) => e.id)).toEqual(["e1"]);
  });
});
