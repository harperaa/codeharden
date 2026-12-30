import { existsSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  computeCostUsd,
  HardenComputeReport,
  HardenLiveSandboxes,
  HardenPlacements,
  HardenSandboxesStatus,
  type HardenSandboxPrice,
  hardenSandboxPrice,
  memoryGbHours,
  NO_CLOUD_USAGE,
  RespondRequest,
} from "@codeden/contracts";
import { afterEach, describe, expect, it } from "vitest";
import { fakeSandboxCloud } from "../src/harden/sandboxes/drivers/fake";
import { HARDEN_LEDGER_FILE, HARDEN_LEDGER_MARKER_FILE } from "../src/harden/sandboxes/ledger-db";
import { createLifecycleEnv, type LifecycleEnv } from "./support/harden-lifecycle-env";
import { FAKE, PHONE } from "./support/harden-sandboxes-env";
import { waitUntil } from "./support/harness";
import { runThisMonth } from "./support/month-run";

/**
 * Cloud sandboxes phase C4 (design §10.3, §14 question 3): what sandboxes cost. The compute
 * ledger books a finished run as its scripted usage × the price table, labelled estimated;
 * budgets count compute; the monthly spending cap refuses new sandboxes and stops idle ones
 * while a running turn finishes; and a ledger that can't be read fails closed without keeping
 * the server from starting.
 */

const MIN = 60_000;
let env: LifecycleEnv;
afterEach(() => env.close());

const price = () => hardenSandboxPrice("fake-sandbox", null) as HardenSandboxPrice;
const today = () => env.sandboxes.ledger.today().day;

/** Book $1+ of compute on the scripted backend this month, with no session. */
function bookSpend(cpuHours: number) {
  const { startedAt: start, endedAt: end } = runThisMonth(env.now(), 2 * MIN, MIN);
  return env.sandboxes.ledger.book({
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
    usage: { ...NO_CLOUD_USAGE, activeCpuMs: cpuHours * 60 * MIN },
    reportedCostUsd: null,
    created: false,
  });
}

describe("the compute ledger", () => {
  it("books a finished run as its scripted usage × the price table; reports say estimated", async () => {
    env = await createLifecycleEnv();
    fakeSandboxCloud.runUsage = ({ wallMs }) => ({
      usage: { activeCpuMs: 6 * MIN, wallMs, ingressBytes: 1e8, egressBytes: 2e8 },
      costUsd: null,
    });
    const id = await env.started();
    const box = env.boxOf(id);
    await env.lifecycle.tick();
    env.advance(30 * MIN);
    await env.lifecycle.tick();
    expect(box.state).toBe("stopped");

    const rows = env.sandboxes.ledger.db.rows({ sandbox: box.name });
    const expected = computeCostUsd(
      { activeCpuMs: 6 * MIN, ingressBytes: 1e8, egressBytes: 2e8 },
      memoryGbHours(4096, 30 * MIN),
      price(),
      true,
    );
    expect(rows.every((r) => r.costSource === "estimated" && r.runEndedAt !== null)).toBe(true);
    expect(rows.reduce((a, r) => a + r.wallMs, 0)).toBe(30 * MIN);
    expect(rows.reduce((a, r) => a + r.costUsd, 0)).toBeCloseTo(expected, 5);
    expect(rows[0]).toMatchObject({ sessionId: id, projectId: env.projectId, source: "user" });

    const days = rows.map((r) => r.day);
    const report = HardenComputeReport.parse(
      (await env.call("GET", `/compute?from=${days[0]}&to=${days.at(-1)}`)).body,
    );
    expect(report).toMatchObject({ estimated: true, ledger: { state: "ok" } });
    expect(report.totalUsd).toBeCloseTo(expected, 5);
    expect(report.bySession).toEqual([
      expect.objectContaining({ key: id, runs: 1, wallMs: 30 * MIN, live: false }),
    ]);
    expect(report.bySource.map((l) => l.label)).toEqual(["You"]);

    const live = HardenLiveSandboxes.parse((await env.call("GET", "/sandboxes")).body);
    expect(live.sandboxes.find((s) => s.name === box.name)).toMatchObject({
      state: "stopped",
      costSource: "estimated",
      wallMs: 30 * MIN,
      activeCpuMs: 6 * MIN,
      stoppedBecause: "Stopped while idle; the next message wakes it",
    });
  });

  it("makes a budget alert fire on compute alone", async () => {
    env = await createLifecycleEnv();
    const { usage } = env.server.services;
    usage.saveSettings({
      budgets: [{ id: "daily-all", projectId: null, period: "daily", limitUsd: 0.5 }],
    });
    expect((await usage.budgets()).budgets[0]?.spentUsd).toBe(0);
    const [row] = bookSpend(10);
    expect(row?.day).toBe(today());
    const raised = await usage.checkAlerts();
    expect(raised.map((i) => i.title)).toEqual([
      expect.stringContaining("Daily budget exceeded: All projects spent $1."),
    ]);
    expect((await usage.budgets()).budgets[0]?.spentUsd).toBeCloseTo(row?.costUsd ?? 0, 6);
    // Factory limits read the same spending.
    expect(usage.spendSince(today()).usd).toBeCloseTo(row?.costUsd ?? 0, 6);
  });

  it("warns a session's timeline once a run costs more an hour than the warning", async () => {
    env = await createLifecycleEnv();
    await env.settings({ hourlyWarnUsd: 0.05, idleStopMinutes: 120 });
    const id = await env.started();
    await env.lifecycle.tick();
    env.advance(20 * MIN);
    await env.lifecycle.tick();
    await env.lifecycle.tick();
    // 4 GB × $0.02 an hour of memory alone: $0.08 an hour, over $0.05; said once.
    expect(env.notes(id)).toEqual(["hourly_warning"]);
  });
});

describe("the monthly spending cap", () => {
  it("refuses a new start with the reason, stops idle and waiting sandboxes, lets a running turn finish", async () => {
    env = await createLifecycleEnv();
    await env.settings({ monthlyCapUsd: 1, idleStopMinutes: 120 });
    const waiting = await env.started();
    const idle = await env.started();
    const running = await env.started();
    await env.send(waiting, "[approval] build it");
    await waitUntil(() => env.status(waiting) === "waiting");
    bookSpend(11);

    await expect(env.start()).rejects.toThrow(/reached its monthly spending cap/);
    const places = HardenPlacements.parse(
      (await env.call("GET", `/placements?projectId=${env.projectId}`)).body,
    );
    expect(places.placements.find((p) => p.backend === FAKE)).toMatchObject({
      available: false,
      code: "spending_cap",
      fixPage: "sandboxes",
    });

    // A turn the server sees running is the only thing that keeps a sandbox going at the cap.
    env.server.services.sessionRepo.update(running, (s) => ({ ...s, status: "running" }));
    await env.lifecycle.tick();
    expect(env.boxOf(idle).state).toBe("stopped");
    expect(env.notes(idle)).toEqual(["spending_stop"]);
    // Review I2: waiting on a person no longer keeps it paying past the cap; the session keeps
    // its place (still waiting) and the note says it resumes when the cap allows.
    expect(env.boxOf(waiting).state).toBe("stopped");
    expect(env.status(waiting)).toBe("waiting");
    expect(env.notes(waiting)).toEqual(["spending_stop"]);
    const said = env.items(waiting, ["notice"]).map((i) => (i.kind === "notice" ? i.message : ""));
    expect(said.some((m) => /resumes when the cap allows/.test(m))).toBe(true);
    expect(env.boxOf(running).state).toBe("running");

    // A stopped one isn't woken at the cap: not by a message, not by an answer.
    await expect(env.send(idle, "more")).rejects.toThrow(/monthly spending cap/);
    const [approval] = env.items(waiting, ["approval_request"]);
    if (approval?.kind !== "approval_request") throw new Error("no approval");
    await expect(
      env.server.services.sessions.respond(
        waiting,
        RespondRequest.parse({
          requestId: approval.requestId,
          response: { kind: "approval", decision: "allow_once" },
        }),
      ),
    ).rejects.toThrow(/monthly spending cap/);
    expect(env.boxOf(waiting).state).toBe("stopped");

    // The running turn finishes; then its sandbox stops too.
    env.server.services.sessionRepo.update(running, (s) => ({ ...s, status: "idle" }));
    await env.lifecycle.tick();
    expect(env.boxOf(running).state).toBe("stopped");

    const status = HardenSandboxesStatus.parse((await env.call("GET", "/status")).body);
    expect(status.backends[0]?.spend).toMatchObject({ state: "reached", capUsd: 1 });
  });

  it("can't be raised from another device; lowering it can", async () => {
    env = await createLifecycleEnv();
    const put = (cap: number | null, peer?: string) =>
      env.call(
        "PUT",
        "/settings",
        {
          defaultBackend: "local",
          backends: { [FAKE]: { ...defaultsWith(cap) } },
          projects: {},
        },
        peer,
      );
    expect((await put(50, PHONE)).status).toBe(403);
    expect((await put(null, PHONE)).status).toBe(403);
    expect((await put(10, PHONE)).status).toBe(200);
    expect((await put(50)).status).toBe(200);
  });
});

function defaultsWith(cap: number | null) {
  return {
    enabled: true,
    region: null,
    sizeId: null,
    runCapMinutes: null,
    concurrency: 4,
    idleStopMinutes: 5,
    waitingStopMinutes: 5,
    network: "restricted",
    extraHosts: [],
    monthlyCapUsd: cap,
    hourlyWarnUsd: 0.5,
  };
}

describe("a ledger that can't be read", () => {
  it("never stops the server; sandboxes are refused with the reason until it reads", async () => {
    env = await createLifecycleEnv({
      prepareHome: (home) => writeFileSync(join(home, HARDEN_LEDGER_FILE), "not a database"),
    });
    const status = HardenSandboxesStatus.parse((await env.call("GET", "/status")).body);
    expect(status.ledger).toMatchObject({ state: "unreadable" });
    expect(status.backends[0]?.spend).toMatchObject({ state: "unknown", monthUsd: null });
    await expect(env.start()).rejects.toThrow(/can't be read/);
    const report = HardenComputeReport.parse(
      (await env.call("GET", `/compute?from=${today()}&to=${today()}`)).body,
    );
    expect(report.ledger.state).toBe("unreadable");

    // Starting a new ledger is this computer's; the old file is set aside, not deleted.
    expect((await env.call("POST", "/ledger/start-over", undefined, PHONE)).status).toBe(403);
    // Not a database: nothing of the month could be carried, and the answer says so.
    expect((await env.call("POST", "/ledger/start-over")).body).toEqual({
      ledger: { state: "ok", reason: null },
      readable: false,
      carried: [],
    });
    expect(
      readdirSync(env.home).some((f) => f.startsWith(`${HARDEN_LEDGER_FILE}.set-aside-`)),
    ).toBe(true);
    await env.started();
  });

  it("is missing, and refuses, when it was made and is gone", async () => {
    env = await createLifecycleEnv({
      prepareHome: (home) =>
        writeFileSync(
          join(home, HARDEN_LEDGER_MARKER_FILE),
          JSON.stringify({ version: 1, createdAt: "2026-11-01T00:00:00.000Z" }),
        ),
    });
    expect(existsSync(join(env.home, HARDEN_LEDGER_FILE))).toBe(false);
    const status = HardenSandboxesStatus.parse((await env.call("GET", "/status")).body);
    expect(status.ledger).toMatchObject({ state: "missing" });
    await expect(env.start()).rejects.toThrow(/missing/);
    expect(existsSync(join(env.home, HARDEN_LEDGER_FILE))).toBe(false);
  });
});
