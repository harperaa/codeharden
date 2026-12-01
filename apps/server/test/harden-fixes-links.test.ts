import { mkdtempSync, rmSync } from "node:fs";
import { createServer, type IncomingHttpHeaders, request, type Server } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  defaultCloudBackendSettings,
  HARDEN_SECURITY_HOLD_TEXT,
  type HardenPublicLinkMade,
  type HardenPublicLinkState,
  NO_CLOUD_USAGE,
} from "@codeden/contracts";
import { portIsFree } from "@codeden/providers";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { DEFAULT_FAKE_CAPABILITIES, fakeSandboxCloud } from "../src/harden/sandboxes/drivers/fake";
import { SecurityHolds } from "../src/harden/sandboxes/security-holds";
import { createLifecycleEnv, type LifecycleEnv } from "./support/harden-lifecycle-env";
import { FAKE } from "./support/harden-sandboxes-env";
import { waitUntil } from "./support/harness";
import { runThisMonth } from "./support/month-run";
import {
  devPreviewCaller,
  type SandboxPreviewSeam,
  sandboxPreviewSeam,
} from "./support/sandbox-preview-seam";

/**
 * The review of the cloud sandboxes' fixes, public links and dev previews on the server: a session
 * held by a security notice gets no link and no preview start, and an open link closes (F1); a
 * link made while public links were switched off is closed before it is handed out (a nit); use of
 * a link keeps a sandbox awake only up to the link's lifetime, and never at the spending cap. The
 * scripted backend's runner and gate are real; a real HTTP server stands in for the dev server.
 */

const MIN = 60_000;
const SETTINGS = {
  command: "run-dev --port {port}",
  prepareCommand: null,
  portVars: ["PORT"],
  urlFrom: "port",
  urlPattern: null,
  pmEnabled: false,
  confirm: true,
};

let env: LifecycleEnv;
let seam: SandboxPreviewSeam;
let preview: ReturnType<typeof devPreviewCaller>;
let devServer: Server | null;
let holdsDir: string;

beforeEach(async () => {
  env = await createLifecycleEnv();
  seam = sandboxPreviewSeam({
    portIsFree: async (port) => port >= 43180 && (await portIsFree(port)),
  });
  preview = devPreviewCaller(env.server.services);
  devServer = null;
  fakeSandboxCloud.capabilities = {
    ...DEFAULT_FAKE_CAPABILITIES,
    publicPorts: { max: 2, providerAuth: false },
  };
  await env.settings({ publicLinks: true, idleStopMinutes: 120, waitingStopMinutes: 120 });
  holdsDir = mkdtempSync(join(tmpdir(), "codeharden-holds-"));
});
afterEach(async () => {
  devServer?.close();
  await env.close();
  seam.detach();
  rmSync(holdsDir, { recursive: true, force: true });
});

function get(url: string, headers: Record<string, string> = {}) {
  return new Promise<{ status: number; headers: IncomingHttpHeaders }>((resolve, reject) => {
    const req = request(url, { headers, agent: false }, (res) => {
      res.resume();
      res.on("end", () => resolve({ status: res.statusCode ?? 0, headers: res.headers }));
    });
    req.on("error", reject);
    req.end();
  });
}

const cookieOf = (a: { headers: IncomingHttpHeaders }) =>
  (a.headers["set-cookie"]?.[0] ?? "").split(";")[0] ?? "";

async function configured(): Promise<string> {
  const id = await env.started();
  seam.attach(env.boxOf(id).home);
  expect((await preview("PUT", `/projects/${env.projectId}`, SETTINGS)).status).toBe(200);
  return id;
}

async function running(): Promise<string> {
  const id = await configured();
  expect((await preview("POST", `/sessions/${id}/start`)).status).toBe(200);
  await waitUntil(() => seam.running().length > 0);
  const port = Number(seam.running().at(-1)?.spec.env.PORT);
  devServer = createServer((_req, res) => res.end("the dev server"));
  await new Promise<void>((r) => devServer?.listen(port, "127.0.0.1", r));
  seam.listening.add(port);
  await waitUntil(async () => {
    await env.server.services.devPreview.tick();
    return (await preview("GET", `/sessions/${id}`)).body.status === "running";
  });
  return id;
}

async function linked(id: string): Promise<{ origin: string; cookie: string }> {
  const res = await env.call("POST", `/sessions/${id}/public-link`, { confirm: true });
  expect(res.status).toBe(200);
  const made = res.body as HardenPublicLinkMade;
  const cookie = cookieOf(await get(made.url));
  expect(cookie).not.toBe("");
  return { origin: new URL(made.url).origin, cookie };
}

const state = async (id: string) =>
  (await env.call("GET", `/sessions/${id}/public-link`)).body as HardenPublicLinkState;

/** A hold book over a file of the test's own, with the session held. */
async function hold(id: string): Promise<SecurityHolds> {
  const holds = new SecurityHolds({
    file: join(holdsDir, "security-holds.json"),
    inSandbox: () => true,
    contain: async () => [],
    now: () => env.now(),
  });
  env.sandboxes.holds = holds;
  await holds.hold({
    sessionId: id,
    projectId: env.projectId,
    repo: "octo/app",
    reason: "refs_changed",
    check: "after",
    changes: [{ ref: "refs/heads/main", before: "a".repeat(40), after: "b".repeat(40) }],
    detail: null,
  });
  return holds;
}

describe("a held session gets no public link and no preview (F1)", () => {
  it("making a link is refused with security_hold, and an open link closes at the sweep", async () => {
    const id = await running();
    const { origin, cookie } = await linked(id);
    const box = env.boxOf(id);
    fakeSandboxCloud.calls = [];
    await hold(id);
    const res = await env.call("POST", `/sessions/${id}/public-link`, { confirm: true });
    expect(res.status).toBe(409);
    expect(res.text).toContain("security_hold");
    // Nothing was opened for it.
    expect(fakeSandboxCloud.calls.some((c) => c.startsWith("openPort "))).toBe(false);
    expect((await state(id)).available).toBe(false);
    expect((await state(id)).reason).toBe(HARDEN_SECURITY_HOLD_TEXT.held);
    // The link it had before the hold closes at the next sweep.
    await env.sandboxes.publicLinks?.sweep();
    expect((await state(id)).link).toBeNull();
    expect(fakeSandboxCloud.ports.has(box.name)).toBe(false);
    await expect(get(`${origin}/`, { cookie })).rejects.toThrow();
  });

  it("a dev preview's start is refused with security_hold, and nothing starts", async () => {
    const id = await configured();
    await hold(id);
    const res = await preview("POST", `/sessions/${id}/start`);
    expect(res.status).toBe(409);
    expect(JSON.stringify(res.body)).toContain("security_hold");
    expect(seam.running()).toHaveLength(0);
  });

  it("once the hold is lifted on this computer, a link can be made again", async () => {
    const id = await running();
    const holds = await hold(id);
    expect((await env.call("POST", `/sessions/${id}/public-link`, { confirm: true })).status).toBe(
      409,
    );
    holds.dismiss(id, false);
    await linked(id);
  });
});

describe("a link made while public links were switched off (a nit)", () => {
  it("is closed before it is handed out, not at the next sweep", async () => {
    const id = await running();
    const backend = await env.sandboxes.cloud.backend(FAKE);
    const driver = backend?.driver as NonNullable<typeof backend>["driver"];
    const open = driver.openPort?.bind(driver);
    // Public links are switched off while the provider opens the port.
    driver.openPort = async (name, port) => {
      const opened = await (open as NonNullable<typeof open>)(name, port);
      void env.call("PUT", "/settings", {
        defaultBackend: "local",
        backends: { [FAKE]: { ...defaultCloudBackendSettings(true), publicLinks: false } },
        projects: {},
      });
      await waitUntil(() => !env.sandboxes.config.settings(driver).publicLinks);
      return opened;
    };
    try {
      const res = await env.call("POST", `/sessions/${id}/public-link`, { confirm: true });
      expect(res.status).toBe(502);
      expect(res.text).toMatch(/couldn't be made/);
    } finally {
      driver.openPort = open;
    }
    expect((await state(id)).link).toBeNull();
    expect(fakeSandboxCloud.ports.has(env.boxOf(id).name)).toBe(false);
  });
});

describe("use keeps a sandbox awake only within the link's lifetime and the caps", () => {
  it("a visitor polling every 4 minutes keeps it no longer than the link lives", async () => {
    const id = await running();
    await env.settings({ publicLinks: true, idleStopMinutes: 5, waitingStopMinutes: 5 });
    const { origin, cookie } = await linked(id);
    const box = env.boxOf(id);
    const handle = () => env.server.services.devPreview.inSandboxes.handle(id);
    // A page left open in a tab polls; the server sweeps links and ticks every minute.
    const poll = async () => {
      const answer = await get(`${origin}/`, { cookie }).catch(() => null);
      if (answer?.status === 200) {
        await waitUntil(async () => {
          await env.server.services.devPreview.tick();
          return handle()?.gateUsedAt !== null;
        });
      }
      await env.sandboxes.publicLinks?.sweep();
      await env.lifecycle.tick();
    };
    await env.lifecycle.tick();
    let minutes = 0;
    while (box.state === "running" && minutes < 90) {
      await poll();
      env.advance(4 * MIN);
      minutes += 4;
      await env.sandboxes.publicLinks?.sweep();
      await env.lifecycle.tick();
    }
    // Kept running while the link lived (60 minutes), then the idle stop came within its 5.
    expect(box.state).toBe("stopped");
    expect(minutes).toBeGreaterThanOrEqual(60);
    expect(minutes).toBeLessThanOrEqual(60 + 5 + 4);
    expect(env.notes(id)).toContain("idle_stop");
    expect((await state(id)).link).toBeNull();
  });

  it("at the spending cap a link in use keeps nothing running", async () => {
    const id = await running();
    const { origin, cookie } = await linked(id);
    const box = env.boxOf(id);
    expect((await get(`${origin}/`, { cookie })).status).toBe(200);
    await waitUntil(async () => {
      await env.server.services.devPreview.tick();
      return env.server.services.devPreview.inSandboxes.handle(id)?.gateUsedAt !== null;
    });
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
    await env.settings({ publicLinks: true, monthlyCapUsd: 1 });
    await env.lifecycle.tick();
    expect(box.state).toBe("stopped");
    expect(env.notes(id)).toContain("spending_stop");
  });
});
