import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  defaultCloudBackendSettings,
  HardenPlacements,
  HardenSessionPlacement,
  HardenSessionPlacementsFile,
  SendMessageRequest,
  StartSessionRequest,
  type StartSessionRequestInit,
} from "@codeden/contracts";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { DEFAULT_FAKE_CAPABILITIES, fakeSandboxCloud } from "../src/harden/sandboxes/drivers/fake";
import { HardenPlacementsView } from "../src/harden/sandboxes/placements";
import { HARDEN_SESSION_PLACEMENTS_FILE } from "../src/harden/sandboxes/session-placements";
import type { HardenSandboxService } from "../src/harden/sandboxes/wrapper";
import { createSandboxesEnv, FAKE, PHONE, type SandboxesEnv } from "./support/harden-sandboxes-env";
import { waitUntil } from "./support/harness";

/**
 * The "Runs on" picker, the server's half (cloud sandboxes phase C3, design §8): the places a
 * session can run with the reason each can't, a start's `hardenPlacement` checked by the server,
 * one session in a sandbox while its project stays on this computer, and the orchestrator's and
 * PMs' lock. The env has no home runner, so a session sent to this computer fails at once with
 * "no runner", which is how these tests see that it went there and not into a sandbox.
 */

let env: SandboxesEnv;
beforeEach(async () => {
  env = await createSandboxesEnv();
});
afterEach(() => env.close());

const placements = async (query: string, peer?: string) => {
  const res = await env.call("GET", `/placements?${query}`, undefined, peer);
  expect(res.status).toBe(200);
  return HardenPlacements.parse(res.body);
};
const placeOf = async (sessionId: string) => {
  const res = await env.call("GET", `/sessions/${sessionId}`);
  expect(res.status).toBe(200);
  return HardenSessionPlacement.parse(res.body);
};
const fakeOf = (list: HardenPlacements) => list.placements.find((p) => p.backend === FAKE);
const recordOf = (sessionId: string) =>
  env.server.runners.list().find((r) => r.sessionId === sessionId);

function start(req: Partial<StartSessionRequestInit>) {
  return env.server.services.sessions.start(
    StartSessionRequest.parse({
      projectId: env.projectId,
      provider: "fake",
      input: { text: "work", attachments: [] },
      ...req,
    }),
  );
}

/** Start a session and wait until its start has run (placed and idle, or failed). */
async function started(req: Partial<StartSessionRequestInit>): Promise<string> {
  const result = await start(req);
  if (result.status !== "started") throw new Error(`not started: ${result.status}`);
  await env.server.services.sessions.launching.get(result.sessionId);
  return result.sessionId;
}
const status = (id: string) => env.server.services.sessionRepo.get(id).status;

/** Save the page's settings: the fake backend's, and where new sessions run by default. */
async function saveSettings(opts: { enabled?: boolean; defaultBackend?: string }) {
  const res = await env.call("PUT", "/settings", {
    defaultBackend: opts.defaultBackend ?? "local",
    backends: { [FAKE]: defaultCloudBackendSettings(opts.enabled ?? true) },
    projects: {},
  });
  expect(res.status).toBe(200);
}

/** A project in a git folder with no GitHub remote. */
async function localOnlyProject(): Promise<string> {
  const dir = mkdtempSync(join(env.home, "plain-"));
  const git = (...args: string[]) => execFileSync("git", ["-C", dir, ...args], { stdio: "pipe" });
  git("init", "-q", "-b", "main");
  git("config", "user.email", "test@example.com");
  git("config", "user.name", "Test");
  writeFileSync(join(dir, "README.md"), "# plain\n");
  git("add", ".");
  git("commit", "-q", "-m", "initial");
  const { project } = await env.server.services.projects.create({
    source: { type: "local", path: dir },
  });
  return project.id;
}

describe("the places a session can run", () => {
  it("list this computer, Docker and the scripted backend, with its size and region", async () => {
    fakeSandboxCloud.hourlyUsd = 0.21;
    const list = await placements(`projectId=${env.projectId}&provider=fake`);
    expect(list.placements.map((p) => [p.backend, p.label, p.where])).toEqual([
      ["local", "This computer", "this-computer"],
      ["docker", "Docker", "container"],
      [FAKE, "Scripted sandboxes", "cloud"],
    ]);
    expect(list.placements[0]).toMatchObject({ available: true, code: "ok" });
    // No Docker in the test env: listed, disabled, with upstream's reason.
    expect(list.placements[1]).toMatchObject({ available: false, code: "not_found" });
    expect(list.placements[1]?.reason).toBeTruthy();
    expect(fakeOf(list)).toMatchObject({
      available: true,
      code: "ok",
      region: null,
      size: { id: "small", vcpus: 2, memoryMb: 4096 },
      network: null,
      hourlyUsd: 0.21,
      capabilities: DEFAULT_FAKE_CAPABILITIES,
    });
    expect(list).toMatchObject({ defaultBackend: "local", locked: null });
    expect(list.notice).toMatch(/personal agent settings/);
  });

  it("start on the project's backend, else the Sandboxes page's default", async () => {
    await saveSettings({ defaultBackend: FAKE });
    expect((await placements(`projectId=${env.projectId}`)).defaultBackend).toBe(FAKE);
    await env.server.services.projects.update(env.projectId, { execution: { backend: "docker" } });
    expect((await placements(`projectId=${env.projectId}`)).defaultBackend).toBe("docker");
  });

  it("show each reason a backend can't be used, disabled, with the page that fixes it", async () => {
    const reasonOf = async () => fakeOf(await placements(`projectId=${env.projectId}`));

    await saveSettings({ enabled: false });
    expect(await reasonOf()).toMatchObject({
      available: false,
      code: "turned_off",
      reason: "Scripted sandboxes is turned off",
      fix: "Turn it on in Settings › Sandboxes",
      fixPage: "sandboxes",
    });

    await saveSettings({ enabled: true });
    fakeSandboxCloud.acceptToken = "right";
    expect(await reasonOf()).toMatchObject({
      code: "not_configured",
      reason: "Scripted sandboxes isn't set up: Test token isn't set",
      fixPage: "sandboxes",
    });

    await env.call("PUT", "/settings/credentials/harden.fake-sandbox.token", { value: "wrong" });
    expect(await reasonOf()).toMatchObject({
      available: false,
      code: "signed_out",
      fixPage: "sandboxes",
    });

    fakeSandboxCloud.acceptToken = null;
    fakeSandboxCloud.status = {
      backend: FAKE,
      available: false,
      code: "detect_failed",
      version: null,
      reason: "The scripted backend is down",
      fix: null,
    };
    await env.call("POST", "/test", { backend: FAKE });
    expect(await reasonOf()).toMatchObject({
      code: "detect_failed",
      reason: "The scripted backend is down",
      fixPage: "sandboxes",
    });
  });

  it("refuse a project that isn't on GitHub, and a provider with no sign-in for sandboxes", async () => {
    const plain = await localOnlyProject();
    expect(fakeOf(await placements(`projectId=${plain}`))).toMatchObject({
      available: false,
      code: "unsupported_project",
      reason:
        "Cloud sandboxes need a GitHub project: each sandbox clones the repository from GitHub",
      fixPage: null,
    });

    const sandboxes = env.server.services.sandboxes as HardenSandboxService;
    const project = env.server.services.projects.get(env.projectId);
    const signedIn = { displayName: "Codex", capabilities: { credentialFree: false } };
    const list = await new HardenPlacementsView(sandboxes).list(project, {
      role: "agent",
      provider: signedIn as never,
      providerId: "codex",
    });
    // C6: the reason links to the page where a sign-in for sandboxes is added.
    expect(fakeOf(list)).toMatchObject({
      available: false,
      code: "needs_credentials",
      reason: "Codex has no sign-in for sandboxes yet",
      fixPage: "sandboxes",
    });
  });

  it("are this computer only for the orchestrator and PMs", async () => {
    await saveSettings({ defaultBackend: FAKE });
    const list = await placements(`projectId=${env.projectId}&role=pm`);
    expect(list.locked).toBe("The orchestrator and PMs run on this computer");
    expect(list.defaultBackend).toBe("local");
    expect(list.placements.filter((p) => p.available).map((p) => p.backend)).toEqual(["local"]);
    expect(fakeOf(list)).toMatchObject({ code: "role_locked", available: false });
  });

  it("are the same for another device, which only reads them", async () => {
    const here = await placements(`projectId=${env.projectId}`);
    expect(await placements(`projectId=${env.projectId}`, PHONE)).toEqual(here);
  });
});

describe("a start's place", () => {
  it("runs one session of a local project in the scripted sandbox and the next one locally", async () => {
    const there = await started({ hardenPlacement: FAKE });
    await waitUntil(() => status(there) === "idle");
    expect(recordOf(there)).toMatchObject({ backend: FAKE, state: "connected" });
    expect(env.server.services.projects.get(env.projectId).execution.backend).toBe("local");
    const placed = await placeOf(there);
    expect(placed.place).toMatchObject({
      backend: FAKE,
      label: "Scripted sandboxes",
      where: "cloud",
      status: "placed",
      sandbox: recordOf(there)?.sandboxRef,
      state: "running",
      region: "local",
      sizeLabel: "2 vCPU · 4 GB",
    });
    expect(placed.next.defaultBackend).toBe("local");

    // The next session follows its project: this computer (no home runner here, so it fails).
    const next = await started({});
    expect(recordOf(next)).toBeUndefined();
    expect(fakeSandboxCloud.sandboxes.size).toBe(1);
    expect(status(next)).toBe("failed");
    expect((await placeOf(next)).place).toMatchObject({ backend: "local", status: "pending" });
  });

  it("runs a session on this computer in a project whose sessions run in sandboxes", async () => {
    await env.server.services.projects.update(env.projectId, { execution: { backend: FAKE } });
    const here = await started({ hardenPlacement: "local" });
    expect(recordOf(here)).toBeUndefined();
    expect(fakeSandboxCloud.sandboxes.size).toBe(0);
    expect(status(here)).toBe("failed");
  });

  it("keeps the place for a start that failed, and the next message makes it there", async () => {
    fakeSandboxCloud.failCreate = new Error("no capacity");
    const id = await started({ hardenPlacement: FAKE });
    expect(status(id)).toBe("failed");
    expect((await placeOf(id)).place).toMatchObject({ backend: FAKE, status: "pending" });

    fakeSandboxCloud.failCreate = null;
    await env.server.services.sessions.send(
      id,
      SendMessageRequest.parse({ input: { text: "again" } }),
    );
    await waitUntil(() => recordOf(id)?.state === "connected");
    expect(recordOf(id)?.backend).toBe(FAKE);
  });

  it("is kept in a file of session ids and places only", async () => {
    const id = await started({ hardenPlacement: FAKE });
    const file = HardenSessionPlacementsFile.parse(
      JSON.parse(readFileSync(join(env.home, HARDEN_SESSION_PLACEMENTS_FILE), "utf8")),
    );
    expect(file).toEqual({ version: 1, sessions: { [id]: FAKE } });
  });

  it("is checked before the duplicate-work check, so two starts of one work at once still meet it", async () => {
    const [first, second] = await Promise.all([
      start({ workKey: "task:same-work", hardenPlacement: FAKE }),
      start({ workKey: "task:same-work", hardenPlacement: FAKE }),
    ]);
    expect([first?.status, second?.status].sort()).toEqual(["conflict", "started"]);
    const id =
      first?.status === "started" ? first.sessionId : (second as { sessionId: string }).sessionId;
    await env.server.services.sessions.launching.get(id);
  });

  it("refuses a place that can't be used now, and starts nothing", async () => {
    await saveSettings({ enabled: false });
    const before = env.server.services.sessionRepo.list().length;
    await expect(start({ hardenPlacement: FAKE })).rejects.toMatchObject({
      status: 400,
      code: "backend_unavailable",
      message: "Scripted sandboxes is turned off. Turn it on in Settings › Sandboxes",
    });
    await expect(start({ hardenPlacement: "docker" })).rejects.toMatchObject({
      status: 400,
      code: "backend_unavailable",
    });
    expect(env.server.services.sessionRepo.list()).toHaveLength(before);
    expect(fakeSandboxCloud.calls.filter((c) => c.startsWith("create"))).toEqual([]);
  });

  it("refuses another place for the orchestrator and PMs", async () => {
    await expect(start({ role: "pm", hardenPlacement: FAKE })).rejects.toMatchObject({
      status: 400,
      code: "placement_locked",
      message: "The orchestrator and PMs run on this computer",
    });
    await expect(
      start({ role: "orchestrator", projectId: null, hardenPlacement: "docker" }),
    ).rejects.toMatchObject({ status: 400, code: "placement_locked" });
    expect(fakeSandboxCloud.sandboxes.size).toBe(0);
  });
});
