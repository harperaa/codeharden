import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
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

/** A driver that answers nothing of its own: it is priced and placed like Vercel in `iad1`. */
function regionPricedDriver(get: () => Promise<never>): CloudSandboxDriver {
  const capabilities = {
    ...DEFAULT_FAKE_CAPABILITIES,
    sizes: [SIZE],
    regions: [{ id: "iad1", label: "Washington, D.C." }],
  } satisfies CloudCapabilities;
  const nothing = async () => {
    throw new Error("not scripted");
  };
  return {
    id: "vercel-sandbox",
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
    hourlyEstimateUsd: () => null,
  };
}

describe("F3: a run whose usage went unread on a region-priced backend (P4)", () => {
  let home: string;
  beforeEach(() => {
    home = mkdtempSync(join(tmpdir(), "harden-review2-"));
  });
  afterEach(() => rmSync(home, { recursive: true, force: true }));

  it("is booked in its region, so it is bounded and the month still counts", async () => {
    const start = new Date(2026, 0, 15, 9, 0).getTime();
    let now = start;
    const zone = () => Intl.DateTimeFormat().resolvedOptions().timeZone;
    const ledger = new ComputeLedger({
      db: new ComputeLedgerDb({ home }),
      timezone: zone,
      now: () => now,
    });
    // The trap: there is no price for "the provider's default", only for iad1.
    expect(hardenSandboxPrice("vercel-sandbox", null)).toBeNull();
    const backend = new CloudExecutionBackend(
      regionPricedDriver(async () => {
        throw new Error("the provider can't be reached");
      }),
      { fake: false, installId: "i-1", settings: () => ({ region: "iad1", sizeId: null }) },
    );
    const booking = new UsageBooking({
      ledger,
      notes: () => null,
      sourceOf: () => null,
      now: () => now,
    });
    now = start + HOUR;
    await booking.finish(backend, "box-1", undefined, undefined, { since: start });
    const counted = ledger.capMonth("vercel-sandbox");
    expect(counted.uncountable).toBeNull();
    const iad1 = hardenSandboxPrice("vercel-sandbox", "iad1");
    if (!iad1) throw new Error("no iad1 row");
    expect(counted.usd).toBeCloseTo(hourlyEstimateUsd(SIZE, iad1), 6);
    // A run whose region isn't known at all is bounded at the backend's highest, not unbounded.
    expect(backend.hourlyUpperUsd(SIZE, null)).toBeCloseTo(hourlyEstimateUsd(SIZE, iad1), 6);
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
    const start = env.now() - 2 * MIN;
    env.sandboxes.ledger.book({
      runId: `elsewhere:${start}`,
      backend: "fake-sandbox",
      sandbox: "elsewhere",
      recordId: null,
      sessionId: null,
      projectId: null,
      source: null,
      startedAt: start,
      endedAt: start + MIN,
      memoryMb: 1024,
      region: null,
      boundHourlyUsd: null,
      usage: { ...NO_CLOUD_USAGE, activeCpuMs: 11 * 60 * MIN },
      reportedCostUsd: null,
      created: false,
    });
  }

  it("F3: an uncountable month names its run, and only this computer can enter its cost", async () => {
    const start = env.now() - HOUR;
    // A run booked before this build, unbounded: the month can't be counted.
    env.sandboxes.ledger.book({
      runId: "old-box:run",
      backend: "fake-sandbox",
      sandbox: "old-box",
      recordId: null,
      sessionId: null,
      projectId: null,
      source: null,
      startedAt: start,
      endedAt: start + 30 * MIN,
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
    await env.settings({ idleStopMinutes: 15, maxConcurrent: 3 });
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
