import { NO_CLOUD_USAGE, RespondRequest, SendMessageRequest } from "@codeden/contracts";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { DEFAULT_FAKE_CAPABILITIES, fakeSandboxCloud } from "../src/harden/sandboxes/drivers/fake";
import { RESTART_CONTINUE_MESSAGE } from "../src/services/sessions/recovery";
import { createLifecycleEnv, type LifecycleEnv } from "./support/harden-lifecycle-env";
import { FAKE } from "./support/harden-sandboxes-env";
import { waitUntil } from "./support/harness";
import { runThisMonth } from "./support/month-run";

/**
 * The review of cloud sandboxes C1–C4, its findings on the spending cap and what keeps a paid
 * sandbox running (I1, I2, M2, M7), on the scripted backend and the test clock.
 */

const MIN = 60_000;
let env: LifecycleEnv;
beforeEach(async () => {
  env = await createLifecycleEnv();
});
afterEach(() => env.close());

const userTexts = (id: string) =>
  env.items(id, ["user_message"]).map((i) => (i.kind === "user_message" ? i.input.text : ""));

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

async function answer(id: string) {
  const [approval] = env.items(id, ["approval_request"]).filter((i) => i.status === "in_progress");
  if (approval?.kind !== "approval_request") throw new Error("no approval");
  return env.server.services.sessions.respond(
    id,
    RespondRequest.parse({
      requestId: approval.requestId,
      response: { kind: "approval", decision: "allow_once" },
    }),
  );
}

describe("I1: at the spending cap no new turn starts on a running sandbox", () => {
  it("refuses the message with the cap's reason; nothing reaches the session", async () => {
    await env.settings({ monthlyCapUsd: 1, idleStopMinutes: 120 });
    const id = await env.started();
    bookSpend();
    const backend = await env.sandboxes.cloud.backend(FAKE);
    if (!backend) throw new Error("no backend");
    expect(env.sandboxes.caps.refusal(backend)).toMatch(/spending cap/);

    await expect(env.send(id, "another turn past the cap")).rejects.toThrow(/spending cap/);
    expect(userTexts(id)).toEqual(["work"]);
    expect(env.status(id)).toBe("idle");
    expect(env.boxOf(id).state).toBe("running");
  });

  it("keeps a message queued before the cap in the queue instead of starting a turn", async () => {
    await env.settings({ monthlyCapUsd: 1, idleStopMinutes: 120 });
    const id = await env.started();
    await env.send(id, "[approval] build it");
    await waitUntil(() => env.status(id) === "waiting");
    const queued = await env.server.services.sessions.send(
      id,
      SendMessageRequest.parse({ input: { text: "queued before the cap" }, whenBusy: "queue" }),
    );
    expect(queued.status).toBe("queued");
    bookSpend();
    // The turn already running finishes (its approval is answered while the sandbox runs)...
    await answer(id);
    await waitUntil(() => env.status(id) === "idle");
    // ...but the queued message doesn't start a new one at the cap: it waits, not lost.
    expect(env.server.services.sessions.hasOutbox(id)).toBe(true);
    expect(userTexts(id)).not.toContain("queued before the cap");
  });
});

describe("I2: waiting on a person is bounded", () => {
  it("below the cap: a waiting sandbox stops after the waiting stop; an answer wakes it and the turn goes on", async () => {
    await env.settings({ idleStopMinutes: 15, waitingStopMinutes: 60 });
    const id = await env.started();
    const box = env.boxOf(id);
    await env.send(id, "[approval] build it");
    await waitUntil(() => env.status(id) === "waiting");
    await env.lifecycle.tick();
    env.advance(16 * MIN);
    await env.lifecycle.tick();
    // Past the idle stop, waiting on the approval: kept, up to the waiting stop.
    expect(box.state).toBe("running");
    env.advance(45 * MIN);
    await env.lifecycle.tick();
    expect(box.state).toBe("stopped");
    expect(env.notes(id)).toEqual(["waiting_stop"]);
    // The session keeps its place.
    expect(env.status(id)).toBe("waiting");

    fakeSandboxCloud.calls = [];
    await answer(id);
    expect(fakeSandboxCloud.calls).toContain(`resume ${box.name}`);
    expect(box.state).toBe("running");
    expect(env.notes(id)).toEqual(["waiting_stop", "woken", "answer_woke"]);
    // The request ended with the stop: recovery continues the turn where it was.
    await waitUntil(() => userTexts(id).includes(RESTART_CONTINUE_MESSAGE));
    await waitUntil(() => env.status(id) === "idle");
  });
});

describe("M2: every resume goes through the gate", () => {
  it("a turn its provider cut off isn't resumed at the cap; its timeline says why", async () => {
    fakeSandboxCloud.capabilities = { ...DEFAULT_FAKE_CAPABILITIES, maxRunMs: 45 * MIN };
    await env.settings({ monthlyCapUsd: 1, idleStopMinutes: 120 });
    const id = await env.started();
    const box = env.boxOf(id);
    await env.send(id, "[approval] build it");
    await waitUntil(() => env.status(id) === "waiting");
    env.advance(45 * MIN);
    await fakeSandboxCloud.halt(box.name, "timeout");
    bookSpend();
    fakeSandboxCloud.calls = [];
    await env.lifecycle.tick();
    expect(fakeSandboxCloud.calls).not.toContain(`resume ${box.name}`);
    expect(box.state).toBe("stopped");
    expect(env.notes(id)).toEqual(["resume_held"]);
    expect(env.sandboxes.ledger.db.marks().map((m) => m.sandbox)).toContain(box.name);
    // Ticks after it leave it stopped.
    await env.lifecycle.tick();
    expect(fakeSandboxCloud.calls).not.toContain(`resume ${box.name}`);
  });

  it("archive doesn't resume a stopped sandbox at the cap to check its clone: kept, with the reason", async () => {
    await env.settings({ monthlyCapUsd: 1, idleStopMinutes: 15 });
    const id = await env.started();
    const box = env.boxOf(id);
    await env.lifecycle.tick();
    env.advance(16 * MIN);
    await env.lifecycle.tick();
    expect(box.state).toBe("stopped");
    bookSpend();
    fakeSandboxCloud.calls = [];
    const { worktree } = await env.server.services.worktreeCleanup.archive(id, { force: false });
    expect(worktree).toMatchObject({ status: "failed" });
    expect(worktree.message).toMatch(/spending cap.*clone couldn't be checked/);
    expect(fakeSandboxCloud.calls).not.toContain(`resume ${box.name}`);
    expect(fakeSandboxCloud.sandboxes.has(box.name)).toBe(true);
  });
});

describe("M7: a start on the project's own backend is checked at once", () => {
  it("is refused with the reason, before any sandbox is made", async () => {
    await env.server.services.projects.update(env.projectId, { execution: { backend: FAKE } });
    await env.settings({ enabled: false });
    fakeSandboxCloud.calls = [];
    await expect(env.start({ hardenPlacement: undefined })).rejects.toMatchObject({
      status: 400,
      code: "backend_unavailable",
    });
    expect(fakeSandboxCloud.calls.filter((c) => c.startsWith("create"))).toEqual([]);
  });
});
