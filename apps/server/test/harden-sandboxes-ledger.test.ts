import { existsSync, mkdtempSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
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
    const { movedTo } = broken.db.startOver(new Date());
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
    const price = hardenSandboxPrice("fake-sandbox") as HardenSandboxPrice;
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
      hardenSandboxPrice("fake-sandbox") as HardenSandboxPrice,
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
