import { describe, expect, it } from "vitest";
import {
  CloudBackendSettings,
  ComputeCostSource,
  ComputeUsageEntry,
  computeCostUsd,
  HARDEN_DEFAULT_MONTHLY_CAP_USD,
  HARDEN_DEFAULT_WAITING_STOP_MINUTES,
  HARDEN_SANDBOX_PRICES,
  HardenBackendSpend,
  HardenComputeReport,
  HardenLedgerMarkerFile,
  HardenLedgerStartOver,
  HardenPlacementCode,
  HardenSandboxPrice,
  HardenSandboxStats,
  HardenSettleRun,
  hardenSandboxPrice,
  hourlyEstimateUsd,
  memoryGbHours,
  RunnerCommand,
  RunnerCommandResults,
  type RunnerStats,
} from "../src";

/** Cloud sandboxes phase C4: the compute ledger, the price table, spending caps and stats. */

describe("the compute ledger's rows", () => {
  it("round-trip, open and finished", () => {
    const entry: ComputeUsageEntry = {
      id: "run-1@2026-11-28",
      runId: "run-1",
      day: "2026-11-28",
      backend: "fake-sandbox",
      sandbox: "ch-abc",
      recordId: "rec-1",
      sessionId: "s1",
      projectId: "p1",
      source: "user",
      runStartedAt: "2026-11-28T10:00:00.000Z",
      runEndedAt: "2026-11-28T11:00:00.000Z",
      wallMs: 3_600_000,
      activeCpuMs: 600_000,
      memoryGbHours: 4,
      ingressBytes: 1000,
      egressBytes: 2000,
      costUsd: 0.12,
      costSource: "estimated",
      priceAsOf: "2026-11-28",
      boundUsd: null,
    };
    expect(ComputeUsageEntry.parse(JSON.parse(JSON.stringify(entry)))).toEqual(entry);
    const open = {
      ...entry,
      runEndedAt: null,
      activeCpuMs: null,
      costSource: "estimated-live",
      boundUsd: 0.3,
    };
    expect(ComputeUsageEntry.parse(open)).toEqual(open);
    const unknown = { ...entry, activeCpuMs: null, costSource: "usage-unknown", costUsd: 0.3 };
    expect(ComputeUsageEntry.parse(unknown)).toEqual(unknown);
    expect(ComputeUsageEntry.safeParse({ ...entry, costUsd: -1 }).success).toBe(false);
  });

  it("reads a row written before the review fixes (no bound): its bound is null", () => {
    const { boundUsd: _bound, ...before } = ComputeUsageEntry.parse({
      id: "r@2026-11-28",
      runId: "r",
      day: "2026-11-28",
      backend: "fake-sandbox",
      sandbox: "ch-abc",
      recordId: null,
      sessionId: null,
      projectId: null,
      source: null,
      runStartedAt: "2026-11-28T10:00:00.000Z",
      runEndedAt: null,
      wallMs: 0,
      activeCpuMs: null,
      memoryGbHours: 0,
      ingressBytes: null,
      egressBytes: null,
      costUsd: 0,
      costSource: "estimated-live",
      priceAsOf: null,
    });
    expect(ComputeUsageEntry.parse(before).boundUsd).toBeNull();
  });

  it("the start-over answer round-trips", () => {
    const answer = {
      ledger: { state: "ok" as const, reason: null },
      readable: true,
      carried: [{ backend: "fake-sandbox" as const, monthUsd: 4.2 }],
    };
    expect(HardenLedgerStartOver.parse(JSON.parse(JSON.stringify(answer)))).toEqual(answer);
  });
});

describe("the price table", () => {
  it("is dated and sourced, one row per backend and region", () => {
    for (const row of HARDEN_SANDBOX_PRICES) expect(HardenSandboxPrice.parse(row)).toEqual(row);
    const keys = HARDEN_SANDBOX_PRICES.flatMap((p) =>
      (p.regions ?? ["*"]).map((region) => `${p.backend}/${region}`),
    );
    expect(new Set(keys).size).toBe(keys.length);
    expect(hardenSandboxPrice("cloudflare-sandbox", null)).toBeNull();
  });

  it("is per region: a region no row covers has no price; the provider's default is its own region", () => {
    expect(hardenSandboxPrice("fake-sandbox", null)).not.toBeNull();
    expect(hardenSandboxPrice("fake-sandbox", "anywhere")).not.toBeNull();
    expect(hardenSandboxPrice("vercel-sandbox", "iad1")?.regions).toEqual(["iad1"]);
    expect(hardenSandboxPrice("vercel-sandbox", "fra1")?.activeCpuHourUsd).toBe(0.184);
    expect(hardenSandboxPrice("vercel-sandbox", "nowhere1")).toBeNull();
    // Vercel's default region is iad1 (C7), so "the provider's default" is priced as iad1.
    expect(hardenSandboxPrice("vercel-sandbox", null)?.regions).toEqual(["iad1"]);
  });

  it("prices usage: active CPU, memory GB-hours, transfer and a creation", () => {
    const price = { ...(hardenSandboxPrice("fake-sandbox", null) as HardenSandboxPrice) };
    const gbHours = memoryGbHours(4096, 30 * 60_000);
    expect(gbHours).toBe(2);
    const usage = { activeCpuMs: 36 * 60_000, ingressBytes: 1e9, egressBytes: 1e9 };
    // 0.6 h × $0.10 + 2 GB-h × $0.02 + 2 GB × $0.10
    expect(computeCostUsd(usage, gbHours, price)).toBeCloseTo(0.06 + 0.04 + 0.2, 6);
    expect(computeCostUsd(usage, gbHours, { ...price, creationUsd: 1 }, true)).toBeCloseTo(1.3, 6);
    // Unknown figures add nothing (the caller marks the row a live estimate).
    expect(
      computeCostUsd({ activeCpuMs: null, ingressBytes: null, egressBytes: null }, 0, price),
    ).toBe(0);
  });

  it("estimates a working hour: every vCPU busy, plus memory", () => {
    const price = hardenSandboxPrice("vercel-sandbox", "iad1") as HardenSandboxPrice;
    const size = { id: "2", vcpus: 2, memoryMb: 4096, label: "2 vCPU, 4 GB" };
    expect(hourlyEstimateUsd(size, price)).toBeCloseTo(2 * 0.128 + 4 * 0.0212, 4);
  });
});

describe("the spending cap", () => {
  it("defaults to $20 a month, also for a settings file from before phase C4", () => {
    const before = {
      enabled: true,
      region: null,
      sizeId: null,
      runCapMinutes: null,
      concurrency: 4,
      idleStopMinutes: 15,
      network: "restricted",
      extraHosts: [],
    };
    const parsed = CloudBackendSettings.parse(before);
    expect(parsed.monthlyCapUsd).toBe(HARDEN_DEFAULT_MONTHLY_CAP_USD);
    expect(HARDEN_DEFAULT_MONTHLY_CAP_USD).toBe(20);
    expect(CloudBackendSettings.parse({ ...before, monthlyCapUsd: null }).monthlyCapUsd).toBeNull();
    expect(CloudBackendSettings.safeParse({ ...before, monthlyCapUsd: 0 }).success).toBe(false);
    // The waiting stop came with the review fixes: an older file gets its default.
    expect(parsed.waitingStopMinutes).toBe(HARDEN_DEFAULT_WAITING_STOP_MINUTES);
    expect(HARDEN_DEFAULT_WAITING_STOP_MINUTES).toBe(5);
    expect(CloudBackendSettings.safeParse({ ...before, waitingStopMinutes: 2 }).success).toBe(
      false,
    );
  });

  it("states and reasons round-trip; the picker has a code for it", () => {
    const spend: HardenBackendSpend = {
      backend: "fake-sandbox",
      month: "2026-11-01",
      monthUsd: null,
      liveBound: false,
      capUsd: 20,
      state: "unknown",
      reason: "The compute ledger can't be read",
      uncountableRun: null,
    };
    expect(HardenBackendSpend.parse(JSON.parse(JSON.stringify(spend)))).toEqual(spend);
    const { liveBound: _l, uncountableRun: _u, ...older } = spend;
    expect(HardenBackendSpend.parse(older).liveBound).toBe(false);
    expect(HardenBackendSpend.parse(older).uncountableRun).toBeNull();
    // Review fixes 2 (F3): the run that makes a month uncountable, and entering its cost.
    const named = {
      ...spend,
      uncountableRun: {
        runId: "box-1:2026-11-02T09:00:00.000Z",
        sandbox: "box-1",
        startedAt: "2026-11-02T09:00:00.000Z",
        endedAt: "2026-11-02T10:00:00.000Z",
      },
    };
    expect(HardenBackendSpend.parse(JSON.parse(JSON.stringify(named)))).toEqual(named);
    const settle = { backend: "fake-sandbox" as const, runId: "box-1:run", amountUsd: 0.42 };
    expect(HardenSettleRun.parse(JSON.parse(JSON.stringify(settle)))).toEqual(settle);
    expect(HardenSettleRun.safeParse({ ...settle, amountUsd: -1 }).success).toBe(false);
    expect(HardenSettleRun.safeParse({ ...settle, amountUsd: 1e6 }).success).toBe(false);
    expect(ComputeCostSource.options).toContain("entered");
    expect(HardenPlacementCode.options).toContain("spending_cap");
    const report: HardenComputeReport = {
      query: { from: "2026-11-01", to: "2026-11-28" },
      ledger: { state: "ok", reason: null },
      totalUsd: 1.5,
      estimated: true,
      bySession: [{ key: "s1", label: "Fix", runs: 2, wallMs: 60_000, costUsd: 1.5, live: true }],
      byProject: [],
      bySource: [],
    };
    expect(HardenComputeReport.parse(JSON.parse(JSON.stringify(report)))).toEqual(report);
    const marker = { version: 1, createdAt: "2026-11-28T09:00:00.000Z" };
    expect(HardenLedgerMarkerFile.parse(JSON.parse(JSON.stringify(marker)))).toEqual(marker);
  });
});

describe("harden.stats", () => {
  it("is a runner command with its result", () => {
    expect(RunnerCommand.parse({ name: "harden.stats" })).toEqual({ name: "harden.stats" });
    const stats: RunnerStats = {
      available: false,
      reason: "Live figures are read on Linux only",
      cpuUsageUsec: null,
      cpuLimit: null,
      memoryBytes: null,
      memoryLimitBytes: null,
      diskUsedBytes: null,
      diskTotalBytes: null,
      load1: null,
      at: "2026-11-28T10:00:00.000Z",
    };
    expect(RunnerCommandResults["harden.stats"].parse(stats)).toEqual(stats);
    const view = { sessionId: "s1", stats, reason: null };
    expect(HardenSandboxStats.parse(JSON.parse(JSON.stringify(view)))).toEqual(view);
  });

  it("bounds the runner's own words", () => {
    const stats = RunnerCommandResults["harden.stats"];
    const base = {
      available: false,
      cpuUsageUsec: null,
      cpuLimit: null,
      memoryBytes: null,
      memoryLimitBytes: null,
      diskUsedBytes: null,
      diskTotalBytes: null,
      load1: null,
      at: "2026-11-28T10:00:00.000Z",
    };
    expect(stats.safeParse({ ...base, reason: "x".repeat(2000) }).success).toBe(true);
    expect(stats.safeParse({ ...base, reason: "x".repeat(2001) }).success).toBe(false);
  });
});
