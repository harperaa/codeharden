import { Hono } from "hono";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { fakeSandboxCloud } from "../src/harden/sandboxes/drivers/fake";
import type { LifecycleDeps } from "../src/harden/sandboxes/lifecycle";
import { SANDBOX_STOPPED } from "../src/harden/sandboxes/lifecycle-messages";
import { hardenStoppedSandboxGuard } from "../src/harden/sandboxes/stopped-guard";
import { errorResponse } from "../src/routes/validate";
import { createLifecycleEnv, type LifecycleEnv } from "./support/harden-lifecycle-env";
import { waitUntil } from "./support/harness";

/**
 * The review of cloud sandboxes C1–C4: a message racing the idle stop (I3), the mark written
 * before the stop (M1), panels of a stopped sandbox (M10), and typing in a terminal as activity.
 */

const MIN = 60_000;
let env: LifecycleEnv;
beforeEach(async () => {
  env = await createLifecycleEnv();
  await env.settings({ idleStopMinutes: 15 });
});
afterEach(() => env.close());

const userTexts = (id: string) =>
  env.items(id, ["user_message"]).map((i) => (i.kind === "user_message" ? i.input.text : ""));

/** The lifecycle's deps, which the tick reads at each step (a seam for a racing message). */
const depsOf = (env: LifecycleEnv) => (env.lifecycle as unknown as { deps: LifecycleDeps }).deps;

/** Start a session and let it sit idle past the idle stop. */
async function idlePastStop() {
  const id = await env.started();
  await env.lifecycle.tick();
  env.advance(16 * MIN);
  return id;
}

describe("I3: a message and the idle stop never overlap", () => {
  it("a message that arrives while the stop is being decided calls it off and is delivered", async () => {
    const id = await idlePastStop();
    const box = env.boxOf(id);
    const deps = depsOf(env);
    const viewers = deps.viewers;
    let sent: Promise<unknown> | undefined;
    // The tick has read the session idle; the message arrives before it decides.
    deps.viewers = (sessionId) => {
      sent ??= env.send(id, "racing message");
      return viewers(sessionId);
    };
    await env.lifecycle.tick();
    await expect(sent).resolves.toMatchObject({ status: "sent" });
    await waitUntil(() => env.status(id) === "idle" && userTexts(id).includes("racing message"));
    expect(box.state).toBe("running");
    expect(env.notes(id)).toEqual([]);
    expect(env.sandboxes.ledger.db.marks()).toEqual([]);
  });

  it("a message that arrives during the stop waits for it, wakes the sandbox and is delivered", async () => {
    const id = await idlePastStop();
    const box = env.boxOf(id);
    const deps = depsOf(env);
    const ended = deps.previewEnded;
    let sent: Promise<unknown> | undefined;
    // Called inside the stop, after the sandbox stopped and before the stop is done.
    deps.previewEnded = (sessionId, message) => {
      sent ??= env.send(id, "message during the stop");
      ended?.(sessionId, message);
    };
    await env.lifecycle.tick();
    await expect(sent).resolves.toMatchObject({ status: "sent" });
    expect(box.state).toBe("running");
    await waitUntil(
      () => env.status(id) === "idle" && userTexts(id).includes("message during the stop"),
    );
    expect(env.notes(id)).toEqual(["idle_stop", "woken"]);
    // No stale mark: the wake took it away.
    expect(env.sandboxes.ledger.db.marks()).toEqual([]);
  });
});

describe("M1: the mark is written before the stop", () => {
  it("so a restart in the middle of a stop never resumes the sandbox", async () => {
    const id = await idlePastStop();
    const box = env.boxOf(id);
    const backend = await env.sandboxes.cloud.backend("fake-sandbox");
    if (!backend) throw new Error("no backend");
    const stop = backend.driver.stop.bind(backend.driver);
    let markedWhenStopped: string[] = [];
    backend.driver.stop = async (name) => {
      markedWhenStopped = env.sandboxes.ledger.db.marks().map((m) => m.sandbox);
      return stop(name);
    };
    await env.lifecycle.tick();
    expect(box.state).toBe("stopped");
    expect(markedWhenStopped).toEqual([box.name]);
  });
});

describe("M10: a stopped sandbox's panels answer clearly", () => {
  it("git, a file's content, the diff and the browser get 409 sandbox_stopped, never a raw error", async () => {
    const id = await idlePastStop();
    const app = new Hono()
      .onError((e, c) => errorResponse(e, c))
      .use("/sessions/:id/*", hardenStoppedSandboxGuard(env.server.services))
      .all("/sessions/:id/*", (c) => c.json({ reached: true }));
    const get = async (path: string) => {
      const res = await app.request(`/sessions/${id}/${path}`);
      return { status: res.status, body: (await res.json()) as Record<string, unknown> };
    };
    // Running: every panel passes through.
    expect((await get("git/status")).body).toEqual({ reached: true });
    await env.lifecycle.tick();
    expect(env.boxOf(id).state).toBe("stopped");
    fakeSandboxCloud.calls = [];
    for (const path of ["git/status", "files/content", "diff", "checkpoints", "browser/tabs"]) {
      const res = await get(path);
      expect(res.status).toBe(409);
      expect(res.body).toMatchObject({
        error: { code: "sandbox_stopped", message: SANDBOX_STOPPED },
      });
    }
    // Nothing was woken for them, and other routes pass.
    expect(fakeSandboxCloud.calls.filter((c) => c.startsWith("resume"))).toEqual([]);
    expect((await get("files")).body).toEqual({ reached: true });
  });
});

describe("typing in a terminal", () => {
  it("counts as activity for its session's sandbox", async () => {
    const id = await env.started();
    const box = env.boxOf(id);
    await env.lifecycle.terminalOpened(id, "pty-test");
    await env.lifecycle.tick();
    env.advance(10 * MIN);
    env.lifecycle.terminalInput("pty-test");
    env.advance(10 * MIN);
    await env.lifecycle.tick();
    expect(box.state).toBe("running");
    env.advance(6 * MIN);
    await env.lifecycle.tick();
    expect(box.state).toBe("stopped");
  });
});
