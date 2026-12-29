import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { HardenLiveSandboxes, type RunnerRecord } from "@codeden/contracts";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { fakeSandboxCloud } from "../src/harden/sandboxes/drivers/fake";
import type { HardenHandoffs } from "../src/harden/sandboxes/handoff/handoff";
import type { LifecycleDeps } from "../src/harden/sandboxes/lifecycle";
import { mustNotRun } from "../src/harden/sandboxes/lifecycle-kept";
import type { SecurityHolds } from "../src/harden/sandboxes/security-holds";
import { createLifecycleEnv, type LifecycleEnv } from "./support/harden-lifecycle-env";
import { SANDBOX_TOKEN } from "./support/harden-sandboxes-env";

/**
 * The fixes' verification, N0 and N3 (seen live): a sandbox the archive rule keeps (its session
 * archived, or handed over, with work that isn't pushed) ran on outside the idle stop and the
 * spending cap until the hourly sweep, and a security hold left its sandbox running (a viewer kept
 * it awake). Now the minute tick stops such a sandbox at once, keeping its disk, books its run,
 * and never deletes it; a held one stays stopped and nothing wakes it. The scripted backend.
 */

const MIN = 60_000;
let env: LifecycleEnv;
beforeEach(async () => {
  env = await createLifecycleEnv();
});
afterEach(() => env.close());

const sandboxName = (id: string) =>
  env.server.runners.list().find((r) => r.sessionId === id && r.state !== "deleted")
    ?.sandboxRef as string;
const box = (name: string) => fakeSandboxCloud.sandboxes.get(name);
const holds = () => env.sandboxes.holds as SecurityHolds;
const live = async () =>
  HardenLiveSandboxes.parse((await env.call("GET", "/sandboxes", undefined)).body).sandboxes;

const finding = (sessionId: string) => ({
  sessionId,
  projectId: env.projectId,
  repo: "acme/app",
  reason: "refs_changed" as const,
  check: "after" as const,
  changes: [{ ref: "refs/tags/v9", before: null, after: "f".repeat(40) }],
  detail: null,
});

/** A session whose clone holds an uncommitted file, archived: its sandbox is kept, running. */
async function kept() {
  const id = await env.started();
  const name = sandboxName(id);
  writeFileSync(join(env.server.services.sessionRepo.get(id).cwd, ".env"), "FAKE=not-real\n");
  const archived = await env.server.services.worktreeCleanup.archive(id, { force: false });
  expect(archived.worktree.status).toBe("kept_changes");
  expect(box(name)?.state).toBe("running");
  return { id, name };
}

describe("N0: a kept sandbox of an archived or handed-off session", () => {
  it("is stopped within one tick, its disk kept, shown as kept with its reason", async () => {
    const { id, name } = await kept();
    await env.lifecycle.tick();
    expect(box(name)?.state).toBe("stopped");
    expect(env.notes(id)).toContain("kept_stop");
    const [row] = await live();
    expect(row).toMatchObject({ name, orphan: true, sessionId: id, state: "stopped" });
    expect(row?.stoppedBecause).toMatch(/^Stopped and kept/);
    // A message doesn't wake a kept sandbox, and the page doesn't say it does.
    expect(row?.stoppedBecause).not.toContain("wakes it");
    // Its run is booked (the ledger has a row for it).
    expect(env.sandboxes.ledger.sandboxTotals("fake-sandbox", name).rows).toBeGreaterThan(0);
  });

  it("is never deleted by the tick, however long it waits; Delete still follows the archive rule", async () => {
    const { name } = await kept();
    for (let i = 0; i < 5; i += 1) {
      env.advance(30 * MIN);
      await env.lifecycle.tick();
    }
    expect(box(name)?.state).toBe("stopped");
    const kept2 = await env.call("POST", `/sandboxes/${name}/delete`, { backend: "fake-sandbox" });
    expect(kept2.body).toMatchObject({ status: "kept_changes" });
    expect(fakeSandboxCloud.sandboxes.has(name)).toBe(true);
  });

  it("at the spending cap: started again from outside, it is stopped at the next tick", async () => {
    const { name } = await kept();
    await env.lifecycle.tick();
    // Someone with the provider's access resumes it; the cap is reached meanwhile.
    const b = box(name);
    if (b) b.state = "running";
    await env.settings({ monthlyCapUsd: 0.01 });
    env.advance(6 * 60 * MIN);
    await env.lifecycle.tick();
    expect(box(name)?.state).toBe("stopped");
    expect(fakeSandboxCloud.sandboxes.has(name)).toBe(true);
  });

  it("a finished handoff's old session: stopped too, even before its archive", async () => {
    const id = await env.started();
    const name = sandboxName(id);
    const handoffs = env.sandboxes.handoffs as HardenHandoffs;
    const holdsOf = handoffs.holds.bind(handoffs);
    handoffs.holds = (sessionId) =>
      sessionId === id ? { code: "handed_off", message: "read-only" } : holdsOf(sessionId);
    await env.lifecycle.tick();
    expect(box(name)?.state).toBe("stopped");
    expect(fakeSandboxCloud.sandboxes.has(name)).toBe(true);
    expect(env.notes(id)).toContain("kept_stop");
  });

  it("leaves a record without a session (a sign-in test's) and a start holding its slot to the sweep", () => {
    const sandboxes = {
      holds: null,
      handoffs: null,
      capacity: { holding: (_b: string, key: string) => key === "starting" },
    } as unknown as Parameters<typeof mustNotRun>[0];
    const record = (sessionId: string | null) =>
      ({ id: "r", backend: "fake-sandbox", sessionId, sandboxRef: "box" }) as RunnerRecord;
    expect(mustNotRun(sandboxes, record(null), undefined)).toBeNull();
    expect(mustNotRun(sandboxes, record("starting"), undefined)).toBeNull();
    expect(mustNotRun(sandboxes, record("gone"), undefined)).toBe("kept_stop");
  });

  it("a live session's sandbox is left alone", async () => {
    const id = await env.started();
    await env.lifecycle.tick();
    expect(box(sandboxName(id))?.state).toBe("running");
  });
});

describe("N11: a handoffs record that names nobody it can be read for", () => {
  it("holds every sandbox and archived session read-only, with the reason", async () => {
    const id = await env.started();
    const { id: archived } = await kept();
    const handoffs = env.sandboxes.handoffs as HardenHandoffs;
    const book = (handoffs as unknown as { book: Record<string, unknown> }).book;
    Object.assign(book, { unreadable: true, blind: true });
    for (const [sessionId, path] of [
      [id, `/sessions/${id}/messages`],
      [archived, `/sessions/${archived}/unarchive`],
    ] as const) {
      expect(handoffs.holds(sessionId)?.code).toBe("handoffs_unreadable");
      const res = await fetch(`${env.server.url}/api${path}`, {
        method: "POST",
        headers: { authorization: `Bearer ${SANDBOX_TOKEN}`, "content-type": "application/json" },
        body: JSON.stringify({ input: { text: "more" } }),
      });
      expect(res.status, path).toBe(409);
      expect(await res.text(), path).toContain("handoffs_unreadable");
    }
  });
});

describe("N8: a review of a held session is refused", () => {
  it("POST /sessions/:id/review gives 409 security_hold", async () => {
    const id = await env.started();
    await holds().hold(finding(id));
    const res = await fetch(`${env.server.url}/api/sessions/${id}/review`, {
      method: "POST",
      headers: { authorization: `Bearer ${SANDBOX_TOKEN}`, "content-type": "application/json" },
      body: JSON.stringify({}),
    });
    expect(res.status).toBe(409);
    expect(await res.text()).toContain("security_hold");
  });
});

describe("N3: a security hold stops the sandbox", () => {
  it("raising it stops the sandbox (disk kept) and says so; a viewer doesn't keep it awake", async () => {
    const id = await env.started();
    const name = sandboxName(id);
    const hold = await holds().hold(finding(id));
    expect(box(name)?.state).toBe("stopped");
    expect(fakeSandboxCloud.sandboxes.has(name)).toBe(true);
    expect(hold.stopped).toContain(
      "its sandbox was stopped (its disk is kept) and stays stopped while held",
    );
    expect(env.notes(id)).toContain("hold_stop");
    // Started again from outside while someone views the session: the tick stops it again.
    const b = box(name);
    if (b) b.state = "running";
    (env.lifecycle as unknown as { deps: LifecycleDeps }).deps.viewers = () => 3;
    await env.lifecycle.tick();
    expect(box(name)?.state).toBe("stopped");
  });

  it("nothing wakes a held sandbox: the files panel, a terminal, a message", async () => {
    const id = await env.started();
    const name = sandboxName(id);
    await holds().hold(finding(id));
    await expect(env.lifecycle.wake(id, "view")).rejects.toMatchObject({ code: "security_hold" });
    await expect(env.lifecycle.wake(id, "terminal")).rejects.toMatchObject({
      code: "security_hold",
    });
    expect(() => env.lifecycle.wake(id, "turn")).toThrow();
    expect(box(name)?.state).toBe("stopped");
    // Lifted on this computer: the next view wakes it again.
    holds().dismiss(id, false);
    await env.lifecycle.wake(id, "view");
    expect(box(name)?.state).toBe("running");
  });
});
