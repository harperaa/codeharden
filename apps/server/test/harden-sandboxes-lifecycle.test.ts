import { readFileSync } from "node:fs";
import { join } from "node:path";
import { HardenPlacements, HardenSandboxStats, RespondRequest } from "@codeden/contracts";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { DEFAULT_FAKE_CAPABILITIES, fakeSandboxCloud } from "../src/harden/sandboxes/drivers/fake";
import { RESTART_CONTINUE_MESSAGE } from "../src/services/sessions/recovery";
import { createLifecycleEnv, type LifecycleEnv } from "./support/harden-lifecycle-env";
import { FAKE } from "./support/harden-sandboxes-env";
import { waitUntil } from "./support/harness";

/**
 * Cloud sandboxes phase C4 (design §5.3, §10.1): the lifecycle on the scripted backend and the
 * test clock. Idle stop and wake on send, the run cap (extended, rolled over between turns, a
 * turn cut off resumed with "you were interrupted"), the concurrency cap with a queued start,
 * and the orphan sweep. No real timers: every step is a `tick` after the clock moved.
 */

const MIN = 60_000;
let env: LifecycleEnv;
beforeEach(async () => {
  env = await createLifecycleEnv();
});
afterEach(() => env.close());

const userTexts = (id: string) =>
  env.items(id, ["user_message"]).map((i) => (i.kind === "user_message" ? i.input.text : ""));

describe("idle stop and wake", () => {
  it("stops an idle sandbox after N minutes; a message wakes it and the session resumes", async () => {
    await env.settings({ idleStopMinutes: 15 });
    const id = await env.started();
    const box = env.boxOf(id);
    await env.lifecycle.tick();
    env.advance(14 * MIN);
    await env.lifecycle.tick();
    expect(box.state).toBe("running");

    env.advance(2 * MIN);
    await env.lifecycle.tick();
    expect(box.state).toBe("stopped");
    expect(env.sandboxes.hub.client(box.spec.recordId)).toBeUndefined();
    expect(env.notes(id)).toEqual(["idle_stop"]);

    // A message wakes it: the sandbox resumes, its runner starts, the session resumes there.
    fakeSandboxCloud.calls = [];
    await env.send(id, "and now this");
    expect(fakeSandboxCloud.calls).toContain(`resume ${box.name}`);
    expect(box.state).toBe("running");
    await waitUntil(() => env.status(id) === "idle" && userTexts(id).includes("and now this"));
    expect(env.notes(id)).toEqual(["idle_stop", "woken"]);
  });
});

describe("live figures", () => {
  it("come from the sandbox's runner when asked, and never wake a stopped one", async () => {
    const id = await env.started();
    const res = await env.call("GET", `/sessions/${id}/stats`);
    const view = HardenSandboxStats.parse(res.body);
    expect(view.reason).toBeNull();
    expect(view.stats?.available).toBe(process.platform === "linux");

    await env.lifecycle.tick();
    env.advance(16 * MIN);
    await env.lifecycle.tick();
    fakeSandboxCloud.calls = [];
    const stopped = HardenSandboxStats.parse((await env.call("GET", `/sessions/${id}/stats`)).body);
    expect(stopped).toMatchObject({ stats: null, reason: "The sandbox isn't running" });
    expect(fakeSandboxCloud.calls).toEqual([]);
  });
});

describe("the run cap", () => {
  beforeEach(() => {
    fakeSandboxCloud.capabilities = { ...DEFAULT_FAKE_CAPABILITIES, maxRunMs: 45 * MIN };
  });

  it("rolls a run near its cap over after the turn, never during it", async () => {
    const id = await env.started();
    const box = env.boxOf(id);
    const firstRun = box.runStartedAt;
    await env.send(id, "[approval] build it");
    await waitUntil(() => env.status(id) === "waiting");

    env.advance(36 * MIN);
    await env.lifecycle.tick();
    expect(box.runStartedAt).toBe(firstRun);
    expect(env.notes(id)).toEqual([]);

    // The turn ends: the next tick rolls the run over, a new run with a fresh cap.
    const [approval] = env.items(id, ["approval_request"]);
    if (approval?.kind !== "approval_request") throw new Error("no approval");
    await env.server.services.sessions.respond(
      id,
      RespondRequest.parse({
        requestId: approval.requestId,
        response: { kind: "approval", decision: "allow_once" },
      }),
    );
    await waitUntil(() => env.status(id) === "idle");
    env.advance(MIN);
    await env.lifecycle.tick();
    expect(box.state).toBe("running");
    expect(box.runStartedAt).not.toBe(firstRun);
    expect(box.runs).toHaveLength(1);
    expect(env.notes(id)).toEqual(["rolled_over"]);
    // The finished run is in the ledger.
    expect(env.sandboxes.ledger.db.finishedRuns([`${box.name}:${firstRun}`]).size).toBe(1);
  });

  it("extends a run instead when the backend can", async () => {
    fakeSandboxCloud.capabilities = {
      ...DEFAULT_FAKE_CAPABILITIES,
      maxRunMs: 120 * MIN,
      extendRun: true,
    };
    const id = await env.started();
    const box = env.boxOf(id);
    box.runTimeoutMs = 30 * MIN;
    await env.send(id, "[approval] build it");
    await waitUntil(() => env.status(id) === "waiting");
    env.advance(25 * MIN);
    await env.lifecycle.tick();
    expect(fakeSandboxCloud.calls).toContain(`extend ${box.name}`);
    expect(box.runTimeoutMs).toBe(90 * MIN);
    expect(box.runs).toHaveLength(0);
  });

  it("resumes a turn its provider cut off at the cap with “you were interrupted”", async () => {
    const id = await env.started();
    const box = env.boxOf(id);
    await env.send(id, "[approval] build it");
    await waitUntil(() => env.status(id) === "waiting");

    env.advance(45 * MIN);
    await fakeSandboxCloud.halt(box.name, "timeout");
    await env.lifecycle.tick();
    expect(box.state).toBe("running");
    expect(env.notes(id)).toContain("run_cap_interrupted");
    await waitUntil(() => userTexts(id).includes(RESTART_CONTINUE_MESSAGE));
    await waitUntil(() => env.status(id) === "idle");
  });
});

describe("the concurrency cap", () => {
  it("queues the start over the cap, says so in the picker, and starts it when one stops", async () => {
    await env.settings({ concurrency: 1, idleStopMinutes: 15 });
    const first = await env.started();
    const placements = HardenPlacements.parse(
      (await env.call("GET", `/placements?projectId=${env.projectId}`)).body,
    );
    expect(placements.placements.find((p) => p.backend === FAKE)).toMatchObject({
      available: true,
      code: "cap_reached",
      reason: expect.stringContaining("its cap"),
    });

    const second = await env.start();
    if (second.status !== "queued") throw new Error(`not queued: ${second.status}`);
    expect(second.behind).toEqual([]);
    const id = second.sessionId;
    expect(env.status(id)).toBe("queued");
    expect(fakeSandboxCloud.sandboxes.size).toBe(1);

    await env.lifecycle.tick();
    env.advance(16 * MIN);
    await env.lifecycle.tick();
    expect(env.boxOf(first).state).toBe("stopped");
    await waitUntil(() => env.status(id) === "idle");
    expect(env.boxOf(id).state).toBe("running");
    expect(fakeSandboxCloud.sandboxes.size).toBe(2);

    // The first can't wake while the second holds the only slot.
    await expect(env.send(first, "again")).rejects.toThrow(/its cap/);
  });
});

describe("the orphan sweep", () => {
  it("stops only this install's sandboxes without a live session, and never deletes one", async () => {
    const live = await env.started();
    const install = readFileSync(join(env.home, "install-id"), "utf8").trim();
    const driver = (await env.sandboxes.cloud.backend(FAKE))?.driver;
    if (!driver) throw new Error("no fake driver");
    const spec = (recordId: string, labels: Record<string, string>) => ({
      recordId,
      sessionId: "gone-session",
      projectId: env.projectId,
      image: "fake-runner",
      size: DEFAULT_FAKE_CAPABILITIES.sizes[0] as (typeof DEFAULT_FAKE_CAPABILITIES.sizes)[0],
      region: null,
      labels,
      fake: true,
    });
    const orphan = await driver.create(spec("orphan-1", { "codeharden.install": install }));
    // This install made it (a provision books the name first), and lost its session since.
    (await env.sandboxes.cloud.backend(FAKE))?.created?.add(orphan.name);
    const other = await driver.create(spec("other-1", { "codeharden.install": "0123456789ab" }));
    // Labelled as this install's by someone else: not in the book, so not this install's (M7).
    const forged = await driver.create(spec("forged-1", { "codeharden.install": install }));
    env.advance(30 * MIN);

    fakeSandboxCloud.calls = [];
    expect(await env.lifecycle.sweep()).toEqual([orphan.name]);
    expect(fakeSandboxCloud.sandboxes.get(orphan.name)?.state).toBe("stopped");
    expect(fakeSandboxCloud.sandboxes.get(other.name)?.state).toBe("running");
    expect(fakeSandboxCloud.sandboxes.get(forged.name)?.state).toBe("running");
    expect(env.boxOf(live).state).toBe("running");
    expect(fakeSandboxCloud.calls.filter((c) => c.startsWith("remove"))).toEqual([]);
    expect((await driver.list()).map((s) => s.name).sort()).toEqual(
      [env.boxOf(live).name, orphan.name, forged.name].sort(),
    );
    // Nor is it on the page or counted: the backend lists what its book names.
    const own = await (await env.sandboxes.cloud.backend(FAKE))?.listOwn();
    expect(own?.map((s) => s.name)).not.toContain(forged.name);
  });
});
