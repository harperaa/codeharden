import type { ComputeUsageEntry, HardenComputeLine, UsageSource } from "@codeden/contracts";
import { describe, expect, it } from "vitest";
import { computeReport, isStorageRow } from "../src/harden/sandboxes/compute-report";

/**
 * The Usage page's compute report (`compute-report.ts`), read over plain ledger rows: what a
 * runner image's rows are, how a line's parts relate to its total, and the lines a session
 * whose project is gone goes on.
 */

const QUERY = { from: "2026-12-01", to: "2026-12-03" };

let n = 0;
function row(over: Partial<ComputeUsageEntry>): ComputeUsageEntry {
  n += 1;
  const runId = over.runId ?? `run-${n}`;
  return {
    id: `${runId}@2026-12-02`,
    runId,
    day: "2026-12-02",
    backend: "fake-sandbox",
    sandbox: "sbx-1",
    recordId: "rec-1",
    sessionId: "ses-1",
    projectId: "prj-1",
    source: "user",
    runStartedAt: "2026-12-02T10:00:00.000Z",
    runEndedAt: "2026-12-02T11:00:00.000Z",
    wallMs: 1000,
    activeCpuMs: null,
    memoryGbHours: 0,
    ingressBytes: null,
    egressBytes: null,
    costUsd: 0,
    costSource: "estimated",
    priceAsOf: "2026-11-01",
    boundUsd: null,
    ...over,
  } as ComputeUsageEntry;
}

const names = {
  session: (id: string) => ({ "ses-1": "Fix the login", "ses-2": "Add tests" })[id] ?? null,
  project: (id: string) => ({ "prj-1": "Shop", "prj-2": "Blog" })[id] ?? null,
  source: (s: UsageSource) => `by ${s}`,
};

const sessionRun = row({ costUsd: 0.5, transferUsd: 0.1, wallMs: 3000 });
const sessionStorage = row({
  runId: "storage:sbx-1:2026-12-02",
  costUsd: 0.02,
  wallMs: 0,
  kind: "session",
});
const imageBuild = row({
  sandbox: "builder-1",
  sessionId: null,
  recordId: null,
  projectId: null,
  source: null,
  costUsd: 0.3,
});
const imageStorage = row({
  runId: "storage:runner-image:us-east:2026-12-02",
  sandbox: "runner-image:us-east",
  sessionId: null,
  recordId: null,
  projectId: null,
  source: null,
  costUsd: 0.04,
  wallMs: 0,
});

const byKey = (lines: HardenComputeLine[], key: string) => lines.find((l) => l.key === key);
const sum = (lines: HardenComputeLine[]) => lines.reduce((a, l) => a + l.costUsd, 0);

describe("isStorageRow", () => {
  it("is a storage: run id, a session's kept disk or a runner image, and nothing else", () => {
    expect(isStorageRow(sessionStorage)).toBe(true);
    expect(isStorageRow(imageStorage)).toBe(true);
    expect(isStorageRow(sessionRun)).toBe(false);
    expect(isStorageRow(row({ runId: "sbx-1:storage:x" }))).toBe(false);
  });
});

describe("the compute report", () => {
  const report = computeReport(
    [imageStorage, sessionRun, imageBuild, sessionStorage],
    QUERY,
    names,
  );

  it("puts a runner image's rows on lines of their own, after every session line", () => {
    for (const lines of [report.bySession, report.byProject, report.bySource]) {
      const kinds = lines.map((l) => l.kind);
      expect(kinds.filter((k) => k === "image")).toHaveLength(2);
      expect(kinds.lastIndexOf("session")).toBeLessThan(kinds.indexOf("image"));
      expect(byKey(lines, "image:prepare")).toMatchObject({
        label: "Runner image: preparing",
        costUsd: 0.3,
        runs: 1,
      });
      expect(byKey(lines, "image:storage:us-east")).toMatchObject({
        label: "Runner image: storage (us-east)",
        costUsd: 0.04,
        storageUsd: 0.04,
        runs: 0,
      });
    }
  });

  it("never adds a runner image's cost to a session, project or starter", () => {
    expect(byKey(report.bySession, "ses-1")).toMatchObject({
      label: "Fix the login",
      costUsd: 0.52,
    });
    expect(byKey(report.byProject, "prj-1")).toMatchObject({ label: "Shop", costUsd: 0.52 });
    expect(byKey(report.bySource, "user")).toMatchObject({ label: "by user", costUsd: 0.52 });
    // No "no project" or "unknown starter" line picks the image rows up either.
    expect(byKey(report.byProject, "none")).toBeUndefined();
    expect(byKey(report.bySource, "unknown")).toBeUndefined();
    expect(byKey(report.bySession, "sandbox:builder-1")).toBeUndefined();
  });

  it("adds up to the same total in each view", () => {
    expect(report.totalUsd).toBe(0.86);
    for (const lines of [report.bySession, report.byProject, report.bySource]) {
      expect(sum(lines)).toBeCloseTo(report.totalUsd, 6);
    }
  });

  it("counts a storage day as storage, not as a run, and keeps the parts within the total", () => {
    const line = byKey(report.bySession, "ses-1");
    expect(line).toMatchObject({ runs: 1, transferUsd: 0.1, storageUsd: 0.02, wallMs: 3000 });
    for (const l of [...report.bySession, ...report.byProject, ...report.bySource]) {
      expect((l.transferUsd ?? 0) + (l.storageUsd ?? 0)).toBeLessThanOrEqual(l.costUsd + 1e-9);
    }
  });

  it("splits one run booked to two days into one run, not two", () => {
    const day1 = row({ runId: "long", day: "2026-12-01", costUsd: 0.1 });
    const day2 = row({ runId: "long", day: "2026-12-02", costUsd: 0.2 });
    const r = computeReport([day1, day2], QUERY, names);
    expect(byKey(r.bySession, "ses-1")).toMatchObject({ runs: 1, costUsd: 0.3 });
  });
});

describe("costs the report can't vouch for", () => {
  it("says all of it is estimated only when no row's cost was reported by the provider", () => {
    const reported = row({ costSource: "reported", costUsd: 1 });
    expect(computeReport([reported], QUERY, names).estimated).toBe(false);
    for (const source of ["usage-unknown", "estimated", "estimated-live", "entered"] as const) {
      expect(computeReport([row({ costSource: source })], QUERY, names).estimated, source).toBe(
        true,
      );
      const mixed = computeReport([reported, row({ costSource: source })], QUERY, names);
      expect(mixed.estimated, source).toBe(false);
    }
  });

  it("counts a run whose usage was never read at the bound it was booked at, never as 0", () => {
    // `usage-unknown` rows are booked finished at their upper bound (`lifecycle-usage.ts`).
    const unread = row({ sessionId: "ses-2", costSource: "usage-unknown", costUsd: 0.75 });
    const r = computeReport([sessionRun, unread], QUERY, names);
    expect(byKey(r.bySession, "ses-2")).toMatchObject({ costUsd: 0.75, runs: 1 });
    expect(r.totalUsd).toBe(1.25);
    expect(r.estimated).toBe(true);
  });

  it("marks a line holding a live estimate as live, and only that line", () => {
    const live = row({ sessionId: "ses-2", costSource: "estimated-live", runEndedAt: null });
    const r = computeReport([sessionRun, live], QUERY, names);
    expect(byKey(r.bySession, "ses-2")?.live).toBe(true);
    expect(byKey(r.bySession, "ses-1")?.live).toBe(false);
  });

  it("adds nothing for a row with no transfer part, and names no starter it doesn't know", () => {
    const old = row({ source: null, costUsd: 0.25 });
    const r = computeReport([old], QUERY, names);
    expect(byKey(r.bySession, "ses-1")).toMatchObject({ costUsd: 0.25, transferUsd: 0 });
    expect(byKey(r.bySource, "unknown")).toMatchObject({ label: "—", costUsd: 0.25 });
  });
});

describe("a session whose project is gone", () => {
  it("goes on a line labelled No project when its project was deleted or can't be named", () => {
    const gone = row({ sessionId: "ses-2", projectId: "prj-deleted", costUsd: 0.2 });
    const none = row({ sessionId: "ses-2", projectId: null, costUsd: 0.1 });
    const r = computeReport([sessionRun, gone, none], QUERY, names);
    expect(byKey(r.byProject, "prj-deleted")).toMatchObject({ label: "No project", costUsd: 0.2 });
    expect(byKey(r.byProject, "none")).toMatchObject({ label: "No project", costUsd: 0.1 });
    expect(byKey(r.byProject, "prj-1")).toMatchObject({ label: "Shop", costUsd: 0.5 });
  });

  it("names a session that is gone by its sandbox", () => {
    const orphan = row({ sessionId: "ses-gone", sandbox: "sbx-9", costUsd: 0.1 });
    const unowned = row({ sessionId: null, sandbox: "sbx-8", recordId: "rec-8", costUsd: 0.1 });
    const r = computeReport([orphan, unowned], QUERY, names);
    expect(byKey(r.bySession, "ses-gone")).toMatchObject({ label: "sbx-9", kind: "session" });
    expect(byKey(r.bySession, "sandbox:sbx-8")).toMatchObject({ label: "sbx-8", kind: "session" });
  });
});
