import { describe, expect, it } from "vitest";
import {
  CloudBackendSettings,
  ComputeUsageEntry,
  computeCostUsd,
  HARDEN_DEFAULT_MONTHLY_CAP_USD,
  HARDEN_SANDBOX_PRICES,
  HardenBackendSpend,
  HardenComputeReport,
  HardenLedgerMarkerFile,
  HardenPlacementCode,
  HardenSandboxPrice,
  HardenSandboxStats,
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
    };
    expect(ComputeUsageEntry.parse(JSON.parse(JSON.stringify(entry)))).toEqual(entry);
    const open = { ...entry, runEndedAt: null, activeCpuMs: null, costSource: "estimated-live" };
    expect(ComputeUsageEntry.parse(open)).toEqual(open);
    expect(ComputeUsageEntry.safeParse({ ...entry, costUsd: -1 }).success).toBe(false);
  });
});

describe("the price table", () => {
  it("is dated and sourced, one row per backend", () => {
    for (const row of HARDEN_SANDBOX_PRICES) expect(HardenSandboxPrice.parse(row)).toEqual(row);
    const backends = HARDEN_SANDBOX_PRICES.map((p) => p.backend);
    expect(new Set(backends).size).toBe(backends.length);
    expect(hardenSandboxPrice("cloudflare-sandbox")).toBeNull();
  });

  it("prices usage: active CPU, memory GB-hours, transfer and a creation", () => {
    const price = { ...(hardenSandboxPrice("fake-sandbox") as HardenSandboxPrice) };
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
    const price = hardenSandboxPrice("vercel-sandbox") as HardenSandboxPrice;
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
  });

  it("states and reasons round-trip; the picker has a code for it", () => {
    const spend: HardenBackendSpend = {
      backend: "fake-sandbox",
      month: "2026-11-01",
      monthUsd: null,
      capUsd: 20,
      state: "unknown",
      reason: "The compute ledger can't be read",
    };
    expect(HardenBackendSpend.parse(JSON.parse(JSON.stringify(spend)))).toEqual(spend);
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
});
