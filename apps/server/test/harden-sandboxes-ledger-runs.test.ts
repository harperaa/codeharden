import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  type CloudCapabilities,
  type CloudSandboxSummary,
  computeRowKind,
  hardenSandboxPrice,
  NO_CLOUD_USAGE,
  type SandboxSize,
} from "@codeden/contracts";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { CloudExecutionBackend } from "../src/harden/sandboxes/backend";
import { ComputeLedger } from "../src/harden/sandboxes/compute";
import type { CloudRunReport, CloudSandboxDriver } from "../src/harden/sandboxes/driver";
import { DEFAULT_FAKE_CAPABILITIES } from "../src/harden/sandboxes/drivers/fake";
import { ComputeLedgerDb } from "../src/harden/sandboxes/ledger-db";
import { liveUsage, UsageBooking } from "../src/harden/sandboxes/lifecycle-usage";

/**
 * The owner's first Vercel sessions (2026-12-01): what the ledger made of one session's run and
 * of a runner image's preparation. Vercel stamps a sandbox's run start (`statusUpdatedAt`) a
 * moment apart from its run's own (`startedAt`), reports a sandbox's usage as totals over all
 * its runs, and reports CPU and transfer only after a run. Figures are the session's record at
 * Vercel: one run of 402,992 ms, 79,919 ms of CPU, 2 vCPU and 4 GB in iad1.
 */

const SIZE: SandboxSize = { id: "m", label: "2 vCPU", vcpus: 2, memoryMb: 4096 };
const RUN_START = Date.parse("2026-01-15T14:05:22.497Z");
const STATUS_AT = RUN_START + 38; // the sandbox's own stamp of the same run's start
const RUN_MS = 402_992;
const CPU_MS = 79_919;
const NAME = "ch-a992737e-41073d";

const CAPS = {
  ...DEFAULT_FAKE_CAPABILITIES,
  sizes: [SIZE],
  regions: [{ id: "iad1", label: "iad1" }],
  usage: { activeCpu: "after-run", memory: "after-run", network: "after-run", cost: "none" },
} satisfies CloudCapabilities;

/** A scripted provider: `box` is what `get` answers, `finished` its finished runs. */
function scripted(state: { box: CloudSandboxSummary | null; finished: CloudRunReport[] }) {
  const nothing = async () => {
    throw new Error("not scripted");
  };
  const driver: CloudSandboxDriver = {
    id: "vercel-sandbox",
    label: "Vercel Sandbox",
    description: null,
    credentials: [],
    defaultEnabled: false,
    capabilities: () => CAPS,
    test: nothing,
    prepare: nothing,
    create: nothing,
    get: async () => state.box,
    resume: nothing,
    stop: async () => undefined,
    remove: nothing,
    list: async () => [],
    start: nothing,
    exec: () => {
      throw new Error("not scripted");
    },
    runnerHome: () => "/home/runner",
    runs: async () => state.finished,
    transferGbUsd: () => 0,
  };
  return new CloudExecutionBackend(driver, {
    fake: false,
    installId: "i-1",
    settings: () => ({ region: "iad1", sizeId: null }),
  });
}

function summary(over: Partial<CloudSandboxSummary>): CloudSandboxSummary {
  return {
    backend: "vercel-sandbox",
    name: NAME,
    recordId: "rec-1",
    sessionId: "s1",
    projectId: "p1",
    state: "running",
    region: "iad1",
    vcpus: 2,
    memoryMb: 4096,
    createdAt: new Date(STATUS_AT).toISOString(),
    runStartedAt: new Date(STATUS_AT).toISOString(),
    runExpiresAt: null,
    usage: NO_CLOUD_USAGE,
    costUsd: null,
    costSource: "estimated",
    version: null,
    installId: "i-1",
    ...over,
  };
}

const finishedRun = (startedAt: number, ms: number, cpu: number): CloudRunReport => ({
  startedAt: new Date(startedAt).toISOString(),
  endedAt: new Date(startedAt + ms).toISOString(),
  usage: { activeCpuMs: cpu, wallMs: ms, ingressBytes: 170_660_428, egressBytes: 2_317_898 },
  costUsd: null,
  stopReason: "stopped",
});

let home: string;
let now: number;
let ledger: ComputeLedger;
let booking: UsageBooking;
beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), "harden-ledger-runs-"));
  now = RUN_START;
  ledger = new ComputeLedger({
    db: new ComputeLedgerDb({ home }),
    timezone: () => "UTC",
    now: () => now,
  });
  booking = new UsageBooking({ ledger, notes: () => null, sourceOf: () => null, now: () => now });
});
afterEach(() => rmSync(home, { recursive: true, force: true }));

const price = () => {
  const p = hardenSandboxPrice("vercel-sandbox", "iad1");
  if (!p) throw new Error("no iad1 price");
  return p;
};

/** The run at the price table: its CPU and its memory for its wall time (transfer is free). */
const runCost = (ms: number, cpu: number) =>
  (cpu / 3_600_000) * price().activeCpuHourUsd + 4 * (ms / 3_600_000) * price().memoryGbHourUsd;

describe("a session's run, live and then finished", () => {
  it("is counted once when the provider's run start differs from the live row's", async () => {
    const state = { box: summary({}), finished: [] as CloudRunReport[] };
    const backend = scripted(state);
    // Live, ticked up to the idle stop.
    now = RUN_START + 6.5 * 60_000;
    await booking.book(backend, state.box as CloudSandboxSummary, undefined, undefined);
    const live = ledger.db.rows({ backend: "vercel-sandbox", sandbox: NAME });
    expect(live).toHaveLength(1);
    expect(live[0]?.runEndedAt).toBeNull();

    // Stopped: Vercel now reports the finished run, under the run's own start.
    now = RUN_START + RUN_MS + 30_000;
    state.box = summary({ state: "stopped", runStartedAt: null });
    state.finished = [finishedRun(RUN_START, RUN_MS, CPU_MS)];
    await booking.book(backend, state.box, undefined, undefined);

    const rows = ledger.db.rows({ backend: "vercel-sandbox", sandbox: NAME });
    expect(rows).toHaveLength(1);
    expect(rows[0]?.runEndedAt).not.toBeNull();
    const totals = ledger.sandboxTotals("vercel-sandbox", NAME);
    expect(totals.wallMs).toBe(RUN_MS);
    // ≈ $0.0123: $0.0028 of CPU and $0.0095 of memory, not the $0.021 of two rows.
    expect(totals.costUsd).toBeCloseTo(runCost(RUN_MS, CPU_MS), 5);
    expect(totals.costUsd).toBeCloseTo(0.0123, 3);
    // Nothing of it is left as live for the cap to count at its bound.
    const month = ledger.capMonth("vercel-sandbox");
    expect(month.liveBound).toBe(false);
    expect(month.usd).toBeCloseTo(totals.costUsd, 6);
  });

  it("a woken run isn't charged the runs before it (the sandbox's totals)", async () => {
    const first = finishedRun(RUN_START, RUN_MS, CPU_MS);
    const wokeAt = RUN_START + 60 * 60_000;
    const state = {
      box: summary({
        runStartedAt: new Date(wokeAt).toISOString(),
        // Vercel's sandbox totals: every earlier run's CPU and transfer.
        usage: { activeCpuMs: CPU_MS, wallMs: RUN_MS, ingressBytes: 1e9, egressBytes: 0 },
      }),
      finished: [first],
    };
    const backend = scripted(state);
    now = wokeAt + 10 * 60_000;
    await booking.book(backend, state.box, undefined, undefined);
    const live = ledger.db
      .rows({ backend: "vercel-sandbox", sandbox: NAME })
      .find((r) => r.runEndedAt === null);
    expect(live?.activeCpuMs).toBeNull();
    expect(live?.costSource).toBe("estimated-live");
    // Ten minutes of memory only.
    expect(live?.costUsd).toBeCloseTo(runCost(10 * 60_000, 0), 6);
  });

  it("a live figure is taken only where the provider reports it live", () => {
    const usage = { activeCpuMs: 5, wallMs: 6, ingressBytes: 7, egressBytes: 8 };
    expect(liveUsage(usage, CAPS.usage)).toEqual({
      activeCpuMs: null,
      wallMs: 6,
      ingressBytes: null,
      egressBytes: null,
    });
    expect(
      liveUsage(usage, { activeCpu: "live", memory: "live", network: "live", cost: "none" }),
    ).toEqual(usage);
  });
});

describe("a runner image's preparation", () => {
  it("is booked as the image's, apart from sessions, with its transfer named", async () => {
    const name = "ch-build-8683d343-6f7702";
    const state = {
      box: summary({ name, recordId: null, sessionId: null, projectId: null, state: "stopped" }),
      finished: [finishedRun(RUN_START, 60_000, 50_000)],
    };
    const backend = scripted(state);
    // Data transfer at a rate (a plan that charges for it, or one that couldn't be read).
    backend.driver.transferGbUsd = () => 0.15;
    now = RUN_START + 2 * 60_000;
    await booking.finish(backend, name, undefined, undefined, {
      since: RUN_START,
      kind: "image-build",
    });
    const [row] = ledger.db.rows({ backend: "vercel-sandbox", sandbox: name });
    expect(row?.kind).toBe("image-build");
    expect(row?.transferUsd).toBeCloseTo((172_978_326 / 1e9) * 0.15, 6);

    const report = ledger.report(
      { from: "2026-01-15", to: "2026-01-15" },
      { session: () => "A session", project: () => null, source: () => "" },
    );
    expect(report.bySession).toEqual([
      expect.objectContaining({
        key: "image:prepare",
        label: "Runner image: preparing",
        kind: "image",
        runs: 1,
        wallMs: 60_000,
        transferUsd: row?.transferUsd,
      }),
    ]);
  });

  it("rows written before kinds were kept are told apart as before", () => {
    const base = { kind: undefined, sessionId: null, recordId: null };
    expect(computeRowKind({ ...base, runId: "ch-build-1:t", sandbox: "ch-build-1" })).toBe(
      "image-build",
    );
    expect(
      computeRowKind({ ...base, runId: "storage:snap_1:2026-01-15", sandbox: "runner-image:iad1" }),
    ).toBe("image-storage");
    expect(
      computeRowKind({
        kind: undefined,
        sessionId: "s1",
        recordId: "rec-1",
        runId: `storage:${NAME}:2026-01-15`,
        sandbox: NAME,
      }),
    ).toBe("session");
  });

  it("the image's storage is its own line after the sessions', with no runs", () => {
    ledger.db.replaceRuns(
      ["storage:snap_1:2026-01-15"],
      [
        {
          id: "storage:snap_1:2026-01-15",
          runId: "storage:snap_1:2026-01-15",
          day: "2026-01-15",
          backend: "vercel-sandbox",
          sandbox: "runner-image:iad1",
          recordId: null,
          sessionId: null,
          projectId: null,
          source: null,
          runStartedAt: "2026-01-15T00:00:00.000Z",
          runEndedAt: "2026-01-15T23:59:59.999Z",
          wallMs: 0,
          activeCpuMs: 0,
          memoryGbHours: 0,
          ingressBytes: null,
          egressBytes: null,
          costUsd: 0.005246,
          costSource: "estimated",
          priceAsOf: "2026-11-28",
          boundUsd: null,
        },
      ],
    );
    ledger.book({
      runId: `${NAME}:run`,
      backend: "vercel-sandbox",
      sandbox: NAME,
      recordId: "rec-1",
      sessionId: "s1",
      projectId: "p1",
      source: null,
      startedAt: RUN_START,
      endedAt: RUN_START + RUN_MS,
      memoryMb: 4096,
      region: "iad1",
      boundHourlyUsd: null,
      usage: { ...NO_CLOUD_USAGE, activeCpuMs: CPU_MS },
      reportedCostUsd: null,
      created: false,
    });
    const report = ledger.report(
      { from: "2026-01-15", to: "2026-01-15" },
      { session: () => "Casual Greeting Exchange", project: () => null, source: () => "" },
    );
    expect(report.bySession.map((l) => [l.label, l.kind, l.runs])).toEqual([
      ["Casual Greeting Exchange", "session", 1],
      ["Runner image: storage (iad1)", "image", 0],
    ]);
    expect(report.bySession[1]?.storageUsd).toBeCloseTo(0.005246, 6);
  });
});
