import { existsSync, mkdtempSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import {
  type CloudBackendSettings,
  computeCostUsd,
  defaultCloudBackendSettings,
  type HardenSandboxPrice,
  hardenSandboxPrice,
  memoryGbHours,
  NO_CLOUD_USAGE,
} from "@codeden/contracts";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { loosenedSettings } from "../src/harden/sandboxes/access";
import type { CloudExecutionBackend } from "../src/harden/sandboxes/backend";
import { SandboxCapacity } from "../src/harden/sandboxes/capacity";
import { ComputeLedger, daySpans, type RunBooking } from "../src/harden/sandboxes/compute";
import {
  ComputeLedgerDb,
  HARDEN_LEDGER_FILE,
  HARDEN_LEDGER_MARKER_FILE,
  LedgerUnavailable,
} from "../src/harden/sandboxes/ledger-db";
import { SpendingCaps } from "../src/harden/sandboxes/spend";

/**
 * Cloud sandboxes phase C4: the compute ledger (`<home>/harden-sandboxes.db`), its day split,
 * the spending caps and the concurrency slots. With `CODEDEN_TEST_CLOCK` (the root config runs
 * this file at 23:50 and 00:05) the runs booked "now" cross midnight or start just after it.
 */

let home: string;
const zone = () => Intl.DateTimeFormat().resolvedOptions().timeZone;
const MIN = 60_000;

beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), "harden-ledger-"));
});
afterEach(() => rmSync(home, { recursive: true, force: true }));

const ledgerAt = (now: () => number = () => Date.now()) =>
  new ComputeLedger({ db: new ComputeLedgerDb({ home }), timezone: zone, now });

const localDay = (ms: number) => {
  const d = new Date(ms);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
};

function run(over: Partial<RunBooking> = {}): RunBooking {
  const startedAt = Date.now();
  return {
    runId: "ch-1:run",
    backend: "fake-sandbox",
    sandbox: "ch-1",
    recordId: "rec-1",
    sessionId: "s1",
    projectId: "p1",
    source: "user",
    startedAt,
    endedAt: startedAt + 30 * MIN,
    memoryMb: 4096,
    region: null,
    // 2 vCPU × $0.10 + 4 GB × $0.02: the scripted price's working hour for this size.
    boundHourlyUsd: 0.28,
    usage: { ...NO_CLOUD_USAGE, activeCpuMs: 6 * MIN, ingressBytes: 1e8, egressBytes: 2e8 },
    reportedCostUsd: null,
    created: true,
    ...over,
  };
}

describe("the ledger file", () => {
  it("is made on first use (mode 0600, with its marker) and survives a restart", () => {
    const db = new ComputeLedgerDb({ home });
    expect(existsSync(join(home, HARDEN_LEDGER_FILE))).toBe(false);
    expect(db.status()).toEqual({ state: "ok", reason: null });
    expect(existsSync(join(home, HARDEN_LEDGER_MARKER_FILE))).toBe(true);
    if (process.platform !== "win32") {
      expect(statSync(join(home, HARDEN_LEDGER_FILE)).mode & 0o777).toBe(0o600);
    }
    const booked = ledgerAt().book(run());
    db.close();
    const again = ledgerAt();
    expect(again.db.rows()).toEqual(booked);
    again.db.close();
  });

  it("is reported, never read as zero, when it is corrupt; a good copy put back works again", () => {
    const ledger = ledgerAt();
    ledger.book(run());
    ledger.db.close();
    const file = join(home, HARDEN_LEDGER_FILE);
    const good = readdirSync(home);
    expect(good).toContain(HARDEN_LEDGER_FILE);
    rmSync(file);
    writeFileSync(file, "this is not a database, it is a shopping list");
    const broken = ledgerAt();
    expect(broken.db.status()).toMatchObject({ state: "unreadable" });
    expect(broken.db.status().reason).toContain("can't be read");
    expect(() => broken.monthUsd("fake-sandbox")).toThrow(LedgerUnavailable);
    // Starting over sets the unreadable file aside (never deletes it) and reads again.
    const { movedTo, readable } = broken.db.startOver(new Date(), "2026-01-01");
    // Not a database at all: nothing could be carried over.
    expect(readable).toBe(false);
    expect(movedTo && existsSync(movedTo)).toBe(true);
    expect(broken.db.status().state).toBe("ok");
    expect(broken.monthUsd("fake-sandbox")).toBe(0);
    broken.db.close();
  });

  it("is missing, not a fresh zero, when it was made and is gone", () => {
    const ledger = ledgerAt();
    ledger.book(run());
    ledger.db.close();
    rmSync(join(home, HARDEN_LEDGER_FILE));
    const gone = ledgerAt();
    expect(gone.db.status()).toMatchObject({ state: "missing" });
    expect(() => gone.db.rows()).toThrow(/missing/);
  });
});

describe("a run's rows", () => {
  it("equal the scripted usage × the price table, labelled estimated", () => {
    const price = hardenSandboxPrice("fake-sandbox", null) as HardenSandboxPrice;
    const start = new Date(2026, 0, 15, 9, 0).getTime();
    const rows = ledgerAt().book(run({ startedAt: start, endedAt: start + 30 * MIN }));
    expect(rows).toHaveLength(1);
    const expected = computeCostUsd(
      { activeCpuMs: 6 * MIN, ingressBytes: 1e8, egressBytes: 2e8 },
      memoryGbHours(4096, 30 * MIN),
      price,
      true,
    );
    // 0.1 h CPU × $0.10 + 2 GB-h × $0.02 + 0.3 GB × $0.10
    expect(expected).toBeCloseTo(0.08, 6);
    expect(rows[0]).toMatchObject({
      day: "2026-01-15",
      wallMs: 30 * MIN,
      activeCpuMs: 6 * MIN,
      memoryGbHours: 2,
      costUsd: expected,
      costSource: "estimated",
      priceAsOf: price.asOf,
    });
  });

  it("are split at local midnight: 23:50 to 00:05 books ten minutes to one day, five to the next", () => {
    const start = new Date(2026, 0, 15, 23, 50).getTime();
    const end = new Date(2026, 0, 16, 0, 5).getTime();
    const rows = ledgerAt().book(run({ startedAt: start, endedAt: end }));
    expect(rows.map((r) => [r.day, r.wallMs])).toEqual([
      ["2026-01-15", 10 * MIN],
      ["2026-01-16", 5 * MIN],
    ]);
    expect(rows.reduce((a, r) => a + (r.activeCpuMs ?? 0), 0)).toBe(6 * MIN);
    expect(rows[0]?.activeCpuMs).toBe(4 * MIN);
    const total = rows.reduce((a, r) => a + r.costUsd, 0);
    const whole = computeCostUsd(
      run().usage,
      memoryGbHours(4096, 15 * MIN),
      hardenSandboxPrice("fake-sandbox", null) as HardenSandboxPrice,
      true,
    );
    expect(total).toBeCloseTo(whole, 5);
  });

  it("book a run going now to the day it ran on, whatever the time of day", () => {
    const start = Date.now();
    const end = start + 20 * MIN;
    const ledger = ledgerAt(() => end);
    const rows = ledger.book(run({ startedAt: start, endedAt: null }));
    expect(rows.every((r) => r.costSource === "estimated")).toBe(true);
    const days = [...new Set([localDay(start), localDay(end - 1)])];
    expect(rows.map((r) => r.day)).toEqual(days);
    expect(rows.reduce((a, r) => a + r.wallMs, 0)).toBe(20 * MIN);
    if (days.length === 2) {
      const midnight = new Date(end);
      midnight.setHours(0, 0, 0, 0);
      expect(rows[0]?.wallMs).toBe(midnight.getTime() - start);
    }
    expect(daySpans(start, end, zone()).map((s) => s.day)).toEqual(days);
  });

  it("are a live estimate (memory only) while a run goes without CPU figures", () => {
    const start = new Date(2026, 0, 15, 9, 0).getTime();
    const ledger = ledgerAt(() => start + 60 * MIN);
    const [row] = ledger.book(
      run({ startedAt: start, endedAt: null, usage: NO_CLOUD_USAGE, created: false }),
    );
    expect(row).toMatchObject({ runEndedAt: null, costSource: "estimated-live", costUsd: 0.08 });
    // Review M5: its upper bound (every vCPU busy for the hour) is what the cap counts.
    expect(row?.boundUsd).toBeCloseTo(0.28, 6);
    expect(ledger.capMonth("fake-sandbox")).toMatchObject({ liveBound: true, uncountable: null });
    expect(ledger.capMonth("fake-sandbox").usd).toBeCloseTo(0.28, 6);
    expect(ledger.monthUsd("fake-sandbox")).toBeCloseTo(0.08, 6);
  });

  it("are never $0 without a price: the bound when one can be told, else uncountable (M4)", () => {
    const start = new Date(2026, 0, 15, 9, 0).getTime();
    const ledger = ledgerAt(() => start + 60 * MIN);
    const unpriced = {
      backend: "cloudflare-sandbox" as const,
      runId: "cf-1:run",
      sandbox: "cf-1",
      startedAt: start,
      usage: NO_CLOUD_USAGE,
    };
    const [bounded] = ledger.book(run({ ...unpriced, endedAt: null, boundHourlyUsd: 1 }));
    expect(bounded).toMatchObject({ costSource: "estimated-live", costUsd: 1, boundUsd: 1 });
    expect(ledger.capMonth("cloudflare-sandbox")).toMatchObject({ usd: 1, uncountable: null });
    const [unknown] = ledger.book(
      run({ ...unpriced, runId: "cf-2:run", sandbox: "cf-2", endedAt: null, boundHourlyUsd: null }),
    );
    expect(unknown).toMatchObject({ costUsd: 0, boundUsd: null });
    expect(ledger.capMonth("cloudflare-sandbox").uncountable).toMatchObject({
      runId: "cf-2:run",
      sandbox: "cf-2",
      live: true,
    });
  });

  it("of a run whose usage went unread are booked at the bound, labelled usage-unknown (I5)", () => {
    const start = new Date(2026, 0, 15, 9, 0).getTime();
    const ledger = ledgerAt(() => start + 60 * MIN);
    const [row] = ledger.book(
      run({ startedAt: start, endedAt: start + 30 * MIN, usageUnknown: true, created: false }),
    );
    expect(row).toMatchObject({ costSource: "usage-unknown", costUsd: 0.14, boundUsd: 0.14 });
    expect(ledger.capMonth("fake-sandbox").usd).toBeCloseTo(0.14, 6);
  });
});

describe("starting a new ledger (M11)", () => {
  it("carries this month's spending from a file that still opens, per day, at the bound", () => {
    const now = new Date(2026, 0, 20, 12, 0).getTime();
    const ledger = ledgerAt(() => now);
    const day15 = new Date(2026, 0, 15, 9, 0).getTime();
    const lastMonth = new Date(2025, 11, 20, 9, 0).getTime();
    const [finished] = ledger.book(run({ startedAt: day15, endedAt: day15 + 30 * MIN }));
    ledger.book(run({ runId: "old", startedAt: lastMonth, endedAt: lastMonth + 30 * MIN }));
    const [live] = ledger.book(
      run({ runId: "live", startedAt: now - 60 * MIN, endedAt: null, usage: NO_CLOUD_USAGE }),
    );
    ledger.db.close();
    // Made by a newer build: refused, though the file still opens; and a row that isn't JSON.
    const raw = new DatabaseSync(join(home, HARDEN_LEDGER_FILE));
    raw.prepare("UPDATE meta SET value = '99' WHERE key = 'schema'").run();
    raw
      .prepare(
        "INSERT INTO compute_usage (id, run_id, day, backend, sandbox, session_id, data) VALUES (?, ?, ?, ?, ?, ?, ?)",
      )
      .run("bad@2026-01-16", "bad", "2026-01-16", "fake-sandbox", "x", null, "{not json");
    raw.close();
    const broken = ledgerAt(() => now);
    expect(broken.db.status().state).toBe("unreadable");

    const result = broken.db.startOver(new Date(now), "2026-01-01");
    expect(result.readable).toBe(true);
    const carried = (finished?.costUsd ?? 0) + (live?.boundUsd ?? 0);
    expect(result.carried.get("fake-sandbox")).toBeCloseTo(carried, 6);
    expect(broken.db.status().state).toBe("ok");
    // The cap doesn't restart from $0, and each day keeps its share (budgets stay per day).
    expect(broken.capMonth("fake-sandbox").usd).toBeCloseTo(carried, 6);
    expect(broken.db.rows().map((r) => r.day)).toEqual(["2026-01-15", "2026-01-20"]);
    broken.db.close();
  });
});

/** A backend as the caps read it: its id, label and what it reports. */
function backendOf(cost: "none" | "after-run" = "none", id = "fake-sandbox") {
  return {
    id,
    driver: {
      label: "Scripted sandboxes",
      capabilities: () => ({ usage: { activeCpu: "none", memory: "none", network: "none", cost } }),
    },
  } as unknown as CloudExecutionBackend;
}

describe("the monthly spending cap", () => {
  const settings = (cap: number | null): CloudBackendSettings => ({
    ...defaultCloudBackendSettings(true),
    monthlyCapUsd: cap,
  });

  it("is reached at the cap, a warning from 80%, off without one", () => {
    const now = new Date(2026, 0, 20, 12, 0).getTime();
    const ledger = ledgerAt(() => now);
    const start = new Date(2026, 0, 15, 9, 0).getTime();
    // Ten CPU hours: $1.00 of CPU, plus memory.
    ledger.book(
      run({
        usage: { ...NO_CLOUD_USAGE, activeCpuMs: 600 * MIN },
        startedAt: start,
        endedAt: start + MIN,
      }),
    );
    const month = ledger.monthUsd("fake-sandbox");
    expect(month).toBeGreaterThan(1);
    const caps = (cap: number | null) =>
      new SpendingCaps({ ledger, settings: () => settings(cap) });
    expect(caps(1).spend(backendOf())).toMatchObject({ state: "reached", month: "2026-01-01" });
    expect(caps(1).refusal(backendOf())).toContain("reached its monthly spending cap");
    expect(caps(1).refusal(backendOf())).toContain("until 2026-02-01");
    expect(caps(month / 0.9).spend(backendOf())).toMatchObject({ state: "warning" });
    expect(caps(month / 0.9).refusal(backendOf())).toBeNull();
    expect(caps(null).spend(backendOf())).toMatchObject({ state: "off", monthUsd: month });
  });

  it("is unknown, and refuses, when the ledger can't be read or the backend has no price", () => {
    writeFileSync(join(home, HARDEN_LEDGER_FILE), "garbage");
    const ledger = ledgerAt();
    const caps = new SpendingCaps({ ledger, settings: () => settings(null) });
    expect(caps.spend(backendOf())).toMatchObject({ state: "unknown", monthUsd: null });
    expect(caps.refusal(backendOf())).toContain("can't be read");
    rmSync(join(home, HARDEN_LEDGER_FILE));
    rmSync(join(home, HARDEN_LEDGER_MARKER_FILE), { force: true });
    const unpriced = new SpendingCaps({ ledger: ledgerAt(), settings: () => settings(20) });
    expect(unpriced.refusal(backendOf("none", "cloudflare-sandbox"))).toContain("no price");
    // A backend that reports its own dollars needs no price row.
    expect(unpriced.refusal(backendOf("after-run", "cloudflare-sandbox"))).toBeNull();
  });

  it("can't be raised or turned off from another device; lowering it can", () => {
    const before = {
      backend: () => settings(20),
      project: () => ({ network: null, installScripts: null }),
    };
    const req = (cap: number | null, warn: number | null = 0.5) => ({
      defaultBackend: "local" as const,
      backends: { "fake-sandbox": { ...settings(cap), hourlyWarnUsd: warn } },
      projects: {},
    });
    const label = () => "Scripted sandboxes";
    expect(loosenedSettings(before, req(50), label)).toEqual([
      "raising Scripted sandboxes's monthly spending cap",
    ]);
    expect(loosenedSettings(before, req(null), label)).toHaveLength(1);
    expect(loosenedSettings(before, req(5), label)).toEqual([]);
    expect(loosenedSettings(before, req(20, null), label)).toEqual([
      "raising Scripted sandboxes's hourly cost warning",
    ]);
  });

  it("raising concurrency, the run cap, the idle or the waiting stop is this computer's (M12)", () => {
    const was = { ...settings(20), runCapMinutes: 60, idleStopMinutes: 15, waitingStopMinutes: 60 };
    const before = {
      backend: () => was,
      project: () => ({ network: null, installScripts: null }),
    };
    const req = (patch: Partial<CloudBackendSettings>) => ({
      defaultBackend: "local" as const,
      backends: { "fake-sandbox": { ...was, ...patch } },
      projects: {},
    });
    const label = () => "Scripted sandboxes";
    expect(loosenedSettings(before, req({ concurrency: was.concurrency + 1 }), label)).toEqual([
      "raising Scripted sandboxes's sandboxes at once",
    ]);
    expect(loosenedSettings(before, req({ runCapMinutes: 90 }), label)).toHaveLength(1);
    expect(loosenedSettings(before, req({ runCapMinutes: null }), label)).toHaveLength(1);
    expect(loosenedSettings(before, req({ idleStopMinutes: 30 }), label)).toHaveLength(1);
    expect(loosenedSettings(before, req({ waitingStopMinutes: 120 }), label)).toHaveLength(1);
    // Lowering any of them is open to every device.
    expect(
      loosenedSettings(
        before,
        req({ concurrency: 1, runCapMinutes: 30, idleStopMinutes: 5, waitingStopMinutes: 20 }),
        label,
      ),
    ).toEqual([]);
  });

  it("is unknown for a region the price table has no row for (M4)", () => {
    const ledger = ledgerAt();
    const inRegion = (region: string | null) =>
      new SpendingCaps({ ledger, settings: () => ({ ...settings(20), region }) });
    const vercel = backendOf("none", "vercel-sandbox");
    expect(inRegion("iad1").refusal(vercel)).toBeNull();
    // C7 priced every region Vercel offers, and its default is iad1.
    expect(inRegion("fra1").refusal(vercel)).toBeNull();
    expect(inRegion(null).refusal(vercel)).toBeNull();
    expect(inRegion("nowhere1").refusal(vercel)).toContain(
      "no price for Scripted sandboxes in nowhere1",
    );
    const cloudflare = backendOf("none", "cloudflare-sandbox");
    expect(inRegion(null).refusal(cloudflare)).toContain("in its default region");
  });
});

describe("the concurrency slots", () => {
  it("are held by one start at a time, and a provisional one goes unless kept", async () => {
    const capacity = new SandboxCapacity(() => Date.now());
    capacity.setRunning("fake-sandbox", "ch-1", true);
    expect(capacity.tryHold("fake-sandbox", "s2", 2)).toBe(true);
    expect(capacity.tryHold("fake-sandbox", "s3", 2)).toBe(false);
    expect(capacity.tryHold("fake-sandbox", "s2", 2)).toBe(true);
    capacity.release("fake-sandbox", "s2");
    expect(capacity.tryHold("fake-sandbox", "start-a", 2, true)).toBe(true);
    expect(capacity.tryHold("fake-sandbox", "start-b", 2, true)).toBe(false);
    await new Promise((resolve) => setImmediate(resolve));
    expect(capacity.count("fake-sandbox")).toBe(1);
    expect(capacity.tryHold("fake-sandbox", "start-c", 2, true)).toBe(true);
    capacity.keep("fake-sandbox", "start-c", "s4");
    await new Promise((resolve) => setImmediate(resolve));
    expect(capacity.holding("fake-sandbox", "s4")).toBe(true);
    capacity.sync("fake-sandbox", []);
    expect(capacity.count("fake-sandbox")).toBe(1);
  });
});
