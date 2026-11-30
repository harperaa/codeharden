import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import WebSocket from "ws";
import { fakeSandboxCloud } from "../src/harden/sandboxes/drivers/fake";
import type { HardenHandoffs } from "../src/harden/sandboxes/handoff/handoff";
import { hardenTerminalOpened, hardenWake } from "../src/harden/sandboxes/hooks";
import { SANDBOX_KEPT } from "../src/harden/sandboxes/lifecycle-messages";
import { hardenPreviewPort } from "../src/harden/sandboxes/preview-port";
import { createLifecycleEnv, type LifecycleEnv } from "./support/harden-lifecycle-env";
import { SANDBOX_TOKEN } from "./support/harden-sandboxes-env";

/**
 * The second verification, B1 (seen live): opening the Files tab or a terminal on an archived or
 * handed-off session woke its kept sandbox, which then ran (and would bill) until the next minute
 * tick stopped it again. Now nothing a person opens or sends starts a kept sandbox: every wake
 * path refuses with 409 `sandbox_kept` and the same rule the tick uses (`mustNotRun`). Only the
 * archive rule's own check (and Delete, which runs it) starts it, through the gate.
 */

let env: LifecycleEnv;
beforeEach(async () => {
  env = await createLifecycleEnv();
});
afterEach(() => env.close());

const sandboxName = (id: string) =>
  env.server.runners.list().find((r) => r.sessionId === id && r.state !== "deleted")
    ?.sandboxRef as string;
const box = (name: string) => fakeSandboxCloud.sandboxes.get(name);

async function api(method: string, path: string, body?: unknown) {
  const res = await fetch(`${env.server.url}/api${path}`, {
    method,
    headers: { authorization: `Bearer ${SANDBOX_TOKEN}`, "content-type": "application/json" },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  return { status: res.status, text: await res.text() };
}

/** A session whose clone holds an uncommitted file, archived and stopped by the tick: kept. */
async function keptArchived() {
  const id = await env.started();
  const name = sandboxName(id);
  writeFileSync(join(env.server.services.sessionRepo.get(id).cwd, ".env"), "FAKE=not-real\n");
  const archived = await env.server.services.worktreeCleanup.archive(id, { force: false });
  expect(archived.worktree.status).toBe("kept_changes");
  await env.lifecycle.tick();
  expect(box(name)?.state).toBe("stopped");
  return { id, name };
}

/** A finished handoff's old session, its sandbox stopped by the tick. */
async function keptHandedOff() {
  const id = await env.started();
  const name = sandboxName(id);
  const handoffs = env.sandboxes.handoffs as HardenHandoffs;
  const holdsOf = handoffs.holds.bind(handoffs);
  handoffs.holds = (sessionId) =>
    sessionId === id ? { code: "handed_off", message: "read-only" } : holdsOf(sessionId);
  await env.lifecycle.tick();
  expect(box(name)?.state).toBe("stopped");
  return { id, name };
}

describe("B1: viewing a kept sandbox never starts it", () => {
  for (const [label, make] of [
    ["archived", keptArchived],
    ["handed off", keptHandedOff],
  ] as const) {
    it(`${label}: files, terminal, browser panel, dev preview, a message, a public link`, async () => {
      const { id, name } = await make();
      const preview = hardenPreviewPort({
        runners: env.server.runners,
        sessions: env.server.services.sessionRepo,
      });
      // The Files tab: a clear 409 with the kept reason, not the runner's connection error.
      const files = await api("GET", `/sessions/${id}/files`);
      expect(files.status).toBe(409);
      expect(files.text).toContain("sandbox_kept");
      expect(files.text).toContain("kept, stopped");
      // A file's content and the browser panel say it too (their guard doesn't wake).
      for (const path of [
        `/sessions/${id}/files/content?path=README.md`,
        `/sessions/${id}/browser/tabs`,
      ]) {
        const res = await api("GET", path);
        expect(res.status, path).toBe(409);
        expect(res.text, path).toContain("kept, stopped");
      }
      // A terminal (a handed-off session is read-only before that) and a dev preview's start.
      await expect(
        Promise.resolve().then(() => hardenTerminalOpened(env.sandboxes, id, "pty-b1")),
      ).rejects.toMatchObject({ status: 409 });
      await expect(Promise.resolve().then(() => preview.wake(id))).rejects.toMatchObject({
        status: 409,
      });
      const sent = await api("POST", `/sessions/${id}/messages`, { input: { text: "more" } });
      expect(sent.status).toBeGreaterThanOrEqual(400);
      const link = await api("POST", `/sessions/${id}/public-link`, { confirm: true });
      expect(link.status).toBeGreaterThanOrEqual(400);
      // The lifecycle's own wakes refuse with the kept reason, whatever the mode.
      for (const mode of ["view", "terminal", "answer", "turn"] as const) {
        await expect(
          Promise.resolve().then(() => env.lifecycle.wake(id, mode)),
          mode,
        ).rejects.toMatchObject({ code: "sandbox_kept", message: SANDBOX_KEPT });
      }
      await expect(env.lifecycle.answer(id)).rejects.toMatchObject({ code: "sandbox_kept" });
      expect(env.lifecycle.stoppedReason(id)).toBe(SANDBOX_KEPT);
      expect(box(name)?.state).toBe("stopped");
      expect(env.notes(id)).not.toContain("woken");
    });
  }

  it("hardenWake for the files list refuses an archived session's kept sandbox", async () => {
    const { id, name } = await keptArchived();
    await expect(hardenWake(env.sandboxes, id, "view")).rejects.toMatchObject({
      code: "sandbox_kept",
    });
    expect(box(name)?.state).toBe("stopped");
  });

  it("the archive rule's own check (Delete) still starts it, through the gate, and keeps it", async () => {
    const { name } = await keptArchived();
    const res = await env.call("POST", `/sandboxes/${name}/delete`, { backend: "fake-sandbox" });
    expect(res.body).toMatchObject({ status: "kept_changes" });
    // Started to check its clone: the check found the uncommitted file and kept it.
    expect(box(name)?.state).toBe("running");
    expect(fakeSandboxCloud.sandboxes.has(name)).toBe(true);
    // The next tick stops it again.
    await env.lifecycle.tick();
    expect(box(name)?.state).toBe("stopped");
  });

  it("B8: a slot held under the session's id doesn't let a wake start its kept sandbox", async () => {
    const { id, name } = await keptArchived();
    const backend = await env.sandboxes.cloud.backend("fake-sandbox");
    if (!backend) throw new Error("no backend");
    // A start, a carry, a rollover or the tick's resume holds a slot under the session's id.
    expect(env.sandboxes.cloud.admit(backend, id)).toBeNull();
    try {
      for (const mode of ["view", "terminal", "answer"] as const) {
        await expect(
          Promise.resolve().then(() => env.lifecycle.wake(id, mode)),
          mode,
        ).rejects.toMatchObject({ code: "sandbox_kept" });
      }
      expect(env.lifecycle.stoppedReason(id)).toBe(SANDBOX_KEPT);
      expect(box(name)?.state).toBe("stopped");
    } finally {
      env.sandboxes.capacity.release(backend.id, id);
    }
  });

  it("the browser panel's socket says the sandbox is kept, not the runner's connection error", async () => {
    const { id, name } = await keptArchived();
    const url = `${env.server.url.replace("http", "ws")}/ws/browser?sessionId=${id}`;
    const ws = new WebSocket(url, { headers: { authorization: `Bearer ${SANDBOX_TOKEN}` } });
    try {
      const first = await new Promise<unknown>((resolve, reject) => {
        ws.once("message", (data) => resolve(JSON.parse(data.toString())));
        ws.once("error", reject);
      });
      expect(first).toEqual({ type: "error", code: "sandbox_stopped", message: SANDBOX_KEPT });
      expect(box(name)?.state).toBe("stopped");
    } finally {
      ws.close();
    }
  });

  it("a live session's stopped sandbox still wakes for its files", async () => {
    const id = await env.started();
    const name = sandboxName(id);
    await env.lifecycle.stop(
      (await env.sandboxes.cloud.backend("fake-sandbox")) as NonNullable<
        Awaited<ReturnType<typeof env.sandboxes.cloud.backend>>
      >,
      name,
      env.server.runners.list().find((r) => r.sandboxRef === name),
      env.server.services.sessionRepo.get(id),
      "idle_stop",
    );
    expect(box(name)?.state).toBe("stopped");
    await env.lifecycle.wake(id, "view");
    expect(box(name)?.state).toBe("running");
  });
});
