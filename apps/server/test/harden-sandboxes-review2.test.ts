import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  type CloudBackendId,
  type CloudCapabilities,
  type HardenBackendSpend,
  hardenSandboxPrice,
  hourlyEstimateUsd,
  NO_CLOUD_USAGE,
  type SandboxSize,
} from "@codeden/contracts";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { CloudExecutionBackend } from "../src/harden/sandboxes/backend";
import { ComputeLedger } from "../src/harden/sandboxes/compute";
import type { CloudSandboxDriver } from "../src/harden/sandboxes/driver";
import { useHardenDeadlineTimer } from "../src/harden/sandboxes/driver-deadline";
import { DEFAULT_FAKE_CAPABILITIES, fakeSandboxCloud } from "../src/harden/sandboxes/drivers/fake";
import { ComputeLedgerDb } from "../src/harden/sandboxes/ledger-db";
import { UsageBooking } from "../src/harden/sandboxes/lifecycle-usage";
import { createLifecycleEnv, type LifecycleEnv } from "./support/harden-lifecycle-env";
import { FAKE, PHONE } from "./support/harden-sandboxes-env";
import { waitUntil } from "./support/harness";
import { manualTimer } from "./support/manual-timer";
import { runThisMonth } from "./support/month-run";

/**
 * The second review of cloud sandboxes (C5, C6): a usage-unknown run on a backend priced by
 * region is still bounded, and a month that can't be counted has a way out on this computer
 * (F3, probe P4); a provider call that never answers fails by its deadline and the lifecycle
 * goes on (F4); at the spending cap a running turn's run isn't extended (F5). The scripted
 * backend, a stub driver priced like Vercel, the test clock and a manual deadline timer.
 */

const MIN = 60_000;
const HOUR = 60 * MIN;
const SIZE: SandboxSize = { id: "m", label: "2 vCPU", vcpus: 2, memoryMb: 4096 };

/**
 * A driver that answers nothing but its regions and, when given, its own estimate; every call
 * to the provider fails (`get` as a provider that can't be reached).
 */
function regionPricedDriver(
  id: CloudBackendId,
  regions: string[],
  estimate: (region: string | null) => number | null,
): CloudSandboxDriver {
  const capabilities = {
    ...DEFAULT_FAKE_CAPABILITIES,
    sizes: [SIZE],
    regions: regions.map((r) => ({ id: r, label: r })),
  } satisfies CloudCapabilities;
  const nothing = async () => {
    throw new Error("not scripted");
  };
  const get = async (): Promise<never> => {
    throw new Error("the provider can't be reached");
  };
  return {
    id,
    label: "Region-priced test backend",
    description: null,
    credentials: [],
    defaultEnabled: false,
    capabilities: () => capabilities,
    test: nothing,
    prepare: nothing,
    create: nothing,
    get,
    resume: nothing,
    stop: nothing,
    remove: nothing,
    list: async () => [],
    start: nothing,
    exec: () => {
      throw new Error("not scripted");
    },
    runnerHome: () => "/home/runner",
    hourlyEstimateUsd: (_size, region) => estimate(region),
  };
}

describe("F3: a run whose usage went unread on a region-priced backend (P4)", () => {
  let home: string;
  beforeEach(() => {
    home = mkdtempSync(join(tmpdir(), "harden-review2-"));
  });
  afterEach(() => rmSync(home, { recursive: true, force: true }));

  const start = new Date(2026, 0, 15, 9, 0).getTime();

  /** An hour-long run of `backend` booked after its provider couldn't be read; its month. */
  async function unreadHour(backend: CloudExecutionBackend) {
    let now = start;
    const zone = () => Intl.DateTimeFormat().resolvedOptions().timeZone;
    const ledger = new ComputeLedger({
      db: new ComputeLedgerDb({ home }),
      timezone: zone,
      now: () => now,
    });
    const booking = new UsageBooking({
      ledger,
      notes: () => null,
      sourceOf: () => null,
      now: () => now,
    });
    now = start + HOUR;
    await booking.finish(backend, "box-1", undefined, undefined, { since: start });
    return ledger.capMonth(backend.id);
  }

  it("is bounded at its own region's price, not the provider default's", async () => {
    // gru1 costs more than iad1, which "the provider's default" is priced as: booked without
    // its region, the run would count for less than it can have cost.
    const backend = new CloudExecutionBackend(
      regionPricedDriver("vercel-sandbox", ["iad1", "gru1"], () => null),
      { fake: false, installId: "i-1", settings: () => ({ region: "gru1", sizeId: null }) },
    );
    const gru1 = hardenSandboxPrice("vercel-sandbox", "gru1");
    const iad1 = hardenSandboxPrice("vercel-sandbox", "iad1");
    if (!gru1 || !iad1) throw new Error("no price rows");
    expect(hourlyEstimateUsd(SIZE, gru1)).toBeGreaterThan(hourlyEstimateUsd(SIZE, iad1));
    const counted = await unreadHour(backend);
    expect(counted.uncountable).toBeNull();
    expect(counted.usd).toBeCloseTo(hourlyEstimateUsd(SIZE, gru1), 6);
  });

  it("is bounded by the driver's estimate for its region where the table has no row (P4)", async () => {
    // The probe's shape: no price row at all, and no estimate for "the provider's default".
    const backend = new CloudExecutionBackend(
      regionPricedDriver("cloudflare-sandbox", ["eu-1"], (r) => (r === "eu-1" ? 0.5 : null)),
      { fake: false, installId: "i-1", settings: () => ({ region: "eu-1", sizeId: null }) },
    );
    expect(hardenSandboxPrice("cloudflare-sandbox", null)).toBeNull();
    const counted = await unreadHour(backend);
    expect(counted.uncountable).toBeNull();
    expect(counted.usd).toBeCloseTo(0.5, 6);
    // A run whose region isn't known at all is bounded at the backend's highest, not unbounded.
    expect(backend.hourlyUpperUsd(SIZE, null)).toBeCloseTo(0.5, 6);
  });
});

describe("the lifecycle (F3's way out, F4, F5)", () => {
  let env: LifecycleEnv;
  const timer = manualTimer();
  beforeEach(async () => {
    env = await createLifecycleEnv();
  });
  afterEach(async () => {
    useHardenDeadlineTimer(null);
    await env.close();
  });

  const backend = async () => {
    const found = await env.sandboxes.cloud.backend(FAKE);
    if (!found) throw new Error("no fake backend");
    return found;
  };

  /** Book eleven CPU hours on the scripted backend this month: over a $1 cap. */
  function bookSpend() {
    const { startedAt: start, endedAt: end } = runThisMonth(env.now(), 2 * MIN, MIN);
    env.sandboxes.ledger.book({
      runId: `elsewhere:${start}`,
      backend: "fake-sandbox",
      sandbox: "elsewhere",
      recordId: null,
      sessionId: null,
      projectId: null,
      source: null,
      startedAt: start,
      endedAt: end,
      memoryMb: 1024,
      region: null,
      boundHourlyUsd: null,
      usage: { ...NO_CLOUD_USAGE, activeCpuMs: 11 * 60 * MIN },
      reportedCostUsd: null,
      created: false,
    });
  }

  it("F3: an uncountable month names its run, and only this computer can enter its cost", async () => {
    // A run booked before this build, unbounded: the month can't be counted. In this month
    // whatever the time of day (`runThisMonth`).
    const { startedAt: start, endedAt: end } = runThisMonth(env.now(), HOUR, 30 * MIN);
    env.sandboxes.ledger.book({
      runId: "old-box:run",
      backend: "fake-sandbox",
      sandbox: "old-box",
      recordId: null,
      sessionId: null,
      projectId: null,
      source: null,
      startedAt: start,
      endedAt: end,
      memoryMb: 1024,
      region: null,
      boundHourlyUsd: null,
      usageUnknown: true,
      usage: NO_CLOUD_USAGE,
      reportedCostUsd: null,
      created: false,
    });
    const spend = env.sandboxes.caps.spend(await backend());
    expect(spend).toMatchObject({
      state: "unknown",
      monthUsd: null,
      uncountableRun: { runId: "old-box:run", sandbox: "old-box" },
    });
    expect(spend.reason).toMatch(/Enter what .* billed for it/);
    expect(env.sandboxes.caps.refusal(await backend())).not.toBeNull();

    const body = { backend: FAKE, runId: "old-box:run", amountUsd: 0.42 };
    const fromPhone = await env.call("POST", "/ledger/settle", body, PHONE);
    expect(fromPhone.status).toBe(403);
    const missing = await env.call("POST", "/ledger/settle", { ...body, runId: "nope" });
    expect(missing.status).toBe(409);
    const settled = await env.call("POST", "/ledger/settle", body);
    expect(settled.status).toBe(200);
    expect(settled.body as HardenBackendSpend).toMatchObject({
      state: "ok",
      monthUsd: 0.42,
      uncountableRun: null,
    });
    const rows = env.sandboxes.ledger.db.rows({ sandbox: "old-box" });
    expect(rows.every((r) => r.costSource === "entered")).toBe(true);
    // A known cost is never overwritten.
    expect((await env.call("POST", "/ledger/settle", body)).status).toBe(409);
  });

  it("F4: a listing that never answers fails by its deadline; the next tick still stops an idle sandbox", async () => {
    useHardenDeadlineTimer(timer);
    await env.settings({ idleStopMinutes: 15 });
    const id = await env.started();
    const box = env.boxOf(id);
    await env.lifecycle.tick();
    fakeSandboxCloud.hangs.push("list");
    const first = env.lifecycle.tick();
    await waitUntil(() => timer.pending() > 0);
    env.advance(16 * MIN);
    timer.fire();
    await first;
    expect(box.state).toBe("running");
    expect(env.logs.some((l) => l.includes("didn't answer list"))).toBe(true);
    await env.lifecycle.tick();
    expect(box.state).toBe("stopped");
  });

  it("F4: one sandbox's hung stop fails alone; the others are stopped in the same tick", async () => {
    useHardenDeadlineTimer(timer);
    await env.settings({ idleStopMinutes: 15, concurrency: 3 });
    const a = await env.started();
    const b = await env.started({ input: { text: "second", attachments: [] } });
    await env.lifecycle.tick();
    env.advance(16 * MIN);
    fakeSandboxCloud.hangs.push("stop");
    const ticking = env.lifecycle.tick();
    await waitUntil(
      () => timer.pending() > 0 && fakeSandboxCloud.calls.some((c) => c.startsWith("stop ")),
    );
    timer.fire();
    await ticking;
    const states = [env.boxOf(a).state, env.boxOf(b).state].sort();
    expect(states).toEqual(["running", "stopped"]);
    expect(env.logs.some((l) => l.includes("didn't answer stop"))).toBe(true);
  });

  it("F4: a message to a sandbox whose stop hung gets a clear answer instead of hanging", async () => {
    useHardenDeadlineTimer(timer);
    await env.settings({ idleStopMinutes: 15 });
    const id = await env.started();
    const box = env.boxOf(id);
    await env.lifecycle.tick();
    env.advance(16 * MIN);
    // The stop never answers, and neither does the provider when the message asks again.
    fakeSandboxCloud.hangs.push("stop", "get");
    const ticking = env.lifecycle.tick();
    await waitUntil(() => fakeSandboxCloud.calls.includes(`stop ${box.name}`));
    const sent = env.send(id, "are you there?").then(
      () => null,
      (error: Error & { code?: string }) => error,
    );
    timer.fire();
    await ticking;
    await waitUntil(() => timer.pending() > 0);
    timer.fire();
    const error = await sent;
    expect(error).toMatchObject({ code: "sandbox_unavailable" });
    expect(error?.message).toMatch(/couldn't be woken: .*didn't answer get/);
    expect(error?.message).toMatch(/its stop didn't finish either: .*didn't answer stop/);
  });

  it("F5: at the spending cap a running turn's run isn't extended; the timeline says so once", async () => {
    fakeSandboxCloud.capabilities = {
      ...DEFAULT_FAKE_CAPABILITIES,
      maxRunMs: 120 * MIN,
      extendRun: true,
    };
    await env.settings({ monthlyCapUsd: 1, idleStopMinutes: 120 });
    const id = await env.started();
    const box = env.boxOf(id);
    box.runTimeoutMs = 30 * MIN;
    // A turn that doesn't end (the runner keeps reporting it running).
    env.server.services.sessionRepo.update(id, (s) => ({ ...s, status: "running" }));
    bookSpend();
    env.advance(25 * MIN);
    fakeSandboxCloud.calls = [];
    await env.lifecycle.tick();
    await env.lifecycle.tick();
    expect(fakeSandboxCloud.calls).not.toContain(`extend ${box.name}`);
    expect(box.runTimeoutMs).toBe(30 * MIN);
    expect(box.state).toBe("running");
    expect(env.notes(id).filter((n) => n === "cap_not_extended")).toHaveLength(1);
    // The run ends at its expiry; at the cap the sandbox is held, not resumed.
    env.advance(6 * MIN);
    await fakeSandboxCloud.halt(box.name, "timeout");
    await env.lifecycle.tick();
    expect(box.state).toBe("stopped");
    expect(env.notes(id)).toContain("resume_held");
  });
});
