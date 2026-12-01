import { NO_CLOUD_USAGE } from "@codeden/contracts";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { installId } from "../src/execution/docker/backend";
import { SANDBOX_LABELS } from "../src/harden/sandboxes/backend";
import { DEFAULT_FAKE_CAPABILITIES, fakeSandboxCloud } from "../src/harden/sandboxes/drivers/fake";
import { createLifecycleEnv, type LifecycleEnv } from "./support/harden-lifecycle-env";
import { FAKE } from "./support/harden-sandboxes-env";
import { waitUntil } from "./support/harness";
import { runThisMonth } from "./support/month-run";

/**
 * The review of cloud sandboxes C1–C4: reattach after a restart only through the gate (I4, M3),
 * and every removal books the sandbox's last run (I5), on the scripted backend and the test
 * clock.
 */

const MIN = 60_000;
let env: LifecycleEnv;
beforeEach(async () => {
  env = await createLifecycleEnv();
});
afterEach(() => env.close());

const backend = async () => {
  const found = await env.sandboxes.cloud.backend(FAKE);
  if (!found) throw new Error("no fake backend");
  return found;
};

/** A ledger that can't be read from now on (its file is fine; every read throws). */
function breakLedger() {
  const fail = () => {
    throw new Error("The compute ledger can't be read (test)");
  };
  env.sandboxes.ledger.db.marks = fail;
  env.sandboxes.ledger.db.rows = fail;
}

describe("I4: reattach resumes only through the gate", () => {
  it("with an unreadable ledger, no stopped sandbox is resumed; the timeline says why", async () => {
    await env.settings({ idleStopMinutes: 15 });
    const id = await env.started();
    const box = env.boxOf(id);
    await env.lifecycle.tick();
    env.advance(16 * MIN);
    await env.lifecycle.tick();
    expect(box.state).toBe("stopped");

    breakLedger();
    expect(env.sandboxes.caps.refusal(await backend())).toMatch(/can't be read/);
    fakeSandboxCloud.calls = [];
    await env.sandboxes.cloud.reattach();
    expect(fakeSandboxCloud.calls).not.toContain(`resume ${box.name}`);
    expect(box.state).toBe("stopped");
    env.lifecycle.noteHeld();
    expect(env.notes(id)).toEqual(["idle_stop", "resume_held"]);
    // A message can't wake it either while the ledger can't be read.
    await expect(env.send(id, "again")).rejects.toThrow(/can't be read/);
  });

  it("at the spending cap, one its provider stopped (unmarked) isn't resumed either", async () => {
    await env.settings({ monthlyCapUsd: 1, idleStopMinutes: 120 });
    const id = await env.started();
    const box = env.boxOf(id);
    await fakeSandboxCloud.halt(box.name);
    await env.sandboxes.hub.remove(box.spec.recordId);
    env.sandboxes.ledger.book({
      runId: "elsewhere:1",
      backend: "fake-sandbox",
      sandbox: "elsewhere",
      recordId: null,
      sessionId: null,
      projectId: null,
      source: null,
      ...runThisMonth(env.now(), 2 * MIN, MIN),
      memoryMb: 1024,
      region: null,
      boundHourlyUsd: null,
      usage: { ...NO_CLOUD_USAGE, activeCpuMs: 11 * 60 * MIN },
      reportedCostUsd: null,
      created: false,
    });
    fakeSandboxCloud.calls = [];
    await env.sandboxes.cloud.reattach();
    expect(fakeSandboxCloud.calls).not.toContain(`resume ${box.name}`);
    expect(env.sandboxes.cloud.held).toEqual([
      { sessionId: id, reason: expect.stringMatching(/monthly spending cap/) },
    ]);
  });

  it("M3: counts the running sandboxes it links against the concurrency cap at once", async () => {
    const id = await env.started();
    const box = env.boxOf(id);
    await env.sandboxes.hub.remove(box.spec.recordId);
    env.sandboxes.capacity.sync("fake-sandbox", []);
    expect(env.sandboxes.capacity.runningCount("fake-sandbox")).toBe(0);
    await env.sandboxes.cloud.reattach();
    expect(env.sandboxes.capacity.runningCount("fake-sandbox")).toBe(1);
    await waitUntil(
      () => env.sandboxes.hub.client(box.spec.recordId)?.status.state === "connected",
    );
  });
});

describe("I5: every removal books the sandbox's last run", () => {
  const cpu20 = () => {
    fakeSandboxCloud.runUsage = ({ wallMs }) => ({
      usage: { activeCpuMs: 20 * MIN, wallMs, ingressBytes: null, egressBytes: null },
      costUsd: null,
    });
  };

  it("archive with force: the run is booked finished with its CPU", async () => {
    cpu20();
    await env.settings({ idleStopMinutes: 120 });
    const id = await env.started();
    const box = env.boxOf(id);
    await env.lifecycle.tick();
    env.advance(30 * MIN);
    await env.lifecycle.tick();
    await env.server.services.worktreeCleanup.archive(id, { force: true });
    await waitUntil(() => !fakeSandboxCloud.sandboxes.has(box.name));
    const rows = env.sandboxes.ledger.db.rows({ sandbox: box.name });
    expect(rows.every((r) => r.runEndedAt !== null && r.costSource === "estimated")).toBe(true);
    expect(rows.reduce((a, r) => a + (r.activeCpuMs ?? 0), 0)).toBe(20 * MIN);
  });

  it("when the provider can't say, the run is booked as usage unknown at its upper bound", async () => {
    await env.settings({ idleStopMinutes: 120, monthlyCapUsd: 50 });
    const id = await env.started();
    const box = env.boxOf(id);
    await env.lifecycle.tick();
    env.advance(30 * MIN);
    await env.lifecycle.tick();
    fakeSandboxCloud.failGet = new Error("the provider can't be reached");
    await env.server.services.worktreeCleanup.archive(id, { force: true });
    await waitUntil(() => !fakeSandboxCloud.sandboxes.has(box.name));
    fakeSandboxCloud.failGet = null;
    const rows = env.sandboxes.ledger.db.rows({ sandbox: box.name });
    expect(rows.length).toBeGreaterThan(0);
    expect(rows.every((r) => r.costSource === "usage-unknown" && r.runEndedAt !== null)).toBe(true);
    // Never zero: the largest size, every vCPU busy for the run (8 × $0.10 + 16 GB × $0.02).
    const total = rows.reduce((a, r) => a + r.costUsd, 0);
    expect(total).toBeCloseTo(1.12 * 0.5, 4);
    expect(env.sandboxes.caps.spend(await backend()).monthUsd).toBeGreaterThanOrEqual(total);
  });

  it("Delete of a sandbox no session speaks for books it too", async () => {
    cpu20();
    const found = await backend();
    const { name } = await found.driver.create({
      recordId: "stray-1",
      sessionId: "gone-session",
      projectId: env.projectId,
      image: "fake-runner:0",
      size: DEFAULT_FAKE_CAPABILITIES.sizes[0] as (typeof DEFAULT_FAKE_CAPABILITIES.sizes)[0],
      region: null,
      labels: { [SANDBOX_LABELS.install]: installId(env.home) },
      fake: true,
    });
    found.created?.add(name);
    await env.lifecycle.tick();
    env.advance(30 * MIN);
    const res = await env.call("POST", `/sandboxes/${name}/delete`, { backend: FAKE, force: true });
    expect(res.body).toMatchObject({ status: "removed" });
    const rows = env.sandboxes.ledger.db.rows({ sandbox: name });
    expect(rows.every((r) => r.runEndedAt !== null)).toBe(true);
    expect(rows.reduce((a, r) => a + (r.activeCpuMs ?? 0), 0)).toBe(20 * MIN);
  });

  it("a failed provisioning books the time since it began, even with nothing booked yet", async () => {
    const found = await backend();
    const { name } = await found.driver.create({
      recordId: "half-made",
      sessionId: "s-half",
      projectId: env.projectId,
      image: "fake-runner:0",
      size: DEFAULT_FAKE_CAPABILITIES.sizes[0] as (typeof DEFAULT_FAKE_CAPABILITIES.sizes)[0],
      region: null,
      labels: { [SANDBOX_LABELS.install]: installId(env.home) },
      fake: true,
    });
    const since = env.now();
    env.advance(6 * MIN);
    fakeSandboxCloud.failGet = new Error("the provider can't be reached");
    await env.sandboxes.cloud.finish(found, name, undefined, undefined, { since });
    fakeSandboxCloud.failGet = null;
    const rows = env.sandboxes.ledger.db.rows({ sandbox: name });
    expect(rows.reduce((a, r) => a + r.wallMs, 0)).toBe(6 * MIN);
    expect(rows.every((r) => r.costSource === "usage-unknown" && r.costUsd > 0)).toBe(true);
  });
});
