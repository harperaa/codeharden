import { createServer, type IncomingHttpHeaders, request, type Server } from "node:http";
import {
  defaultCloudBackendSettings,
  type HardenPublicLinkMade,
  type HardenPublicLinkState,
} from "@codeden/contracts";
import { portIsFree } from "@codeden/providers";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  DEFAULT_FAKE_CAPABILITIES,
  FAKE_SANDBOX_TOKEN,
  fakeSandboxCloud,
} from "../src/harden/sandboxes/drivers/fake";
import { createLifecycleEnv, type LifecycleEnv } from "./support/harden-lifecycle-env";
import { FAKE, PHONE } from "./support/harden-sandboxes-env";
import { waitUntil } from "./support/harness";
import {
  devPreviewCaller,
  type SandboxPreviewSeam,
  sandboxPreviewSeam,
} from "./support/sandbox-preview-seam";

/**
 * The final review of cloud sandboxes, C9 on the server: switching public links off (or the
 * backend, or its credential) closes open links at once (I-C); a link has a lifetime of its own,
 * and only use of the preview keeps a sandbox awake (I-D); a port whose close failed is closed
 * before the sandbox is resumed, or the resume is refused (minor 12). The scripted backend's
 * runner and gate are real; a real HTTP server on the preview's port stands in for the dev server.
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

beforeEach(async () => {
  env = await createLifecycleEnv();
  // Real servers listen on the preview's port: ports of its own, away from the other C9 suite's.
  seam = sandboxPreviewSeam({
    portIsFree: async (port) => port >= 43160 && port < 43180 && (await portIsFree(port)),
  });
  preview = devPreviewCaller(env.server.services);
  devServer = null;
  fakeSandboxCloud.capabilities = {
    ...DEFAULT_FAKE_CAPABILITIES,
    publicPorts: { max: 2, providerAuth: false },
  };
  await env.settings({ publicLinks: true, idleStopMinutes: 120, waitingStopMinutes: 120 });
});
afterEach(async () => {
  fakeSandboxCloud.failClosePort = null;
  devServer?.close();
  await env.close();
  seam.detach();
});

interface Answer {
  status: number;
  headers: IncomingHttpHeaders;
}

function get(url: string, headers: Record<string, string> = {}): Promise<Answer> {
  return new Promise((resolve, reject) => {
    const req = request(url, { headers, agent: false }, (res) => {
      res.resume();
      res.on("end", () => resolve({ status: res.statusCode ?? 0, headers: res.headers }));
    });
    req.on("error", reject);
    req.end();
  });
}

const cookieOf = (a: Answer) => (a.headers["set-cookie"]?.[0] ?? "").split(";")[0] ?? "";

async function running(): Promise<string> {
  const id = await env.started();
  seam.attach(env.boxOf(id).home);
  expect((await preview("PUT", `/projects/${env.projectId}`, SETTINGS)).status).toBe(200);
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

/** A link made, and the browser that opened it signed in. */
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

const put = (patch: Record<string, unknown>, peer?: string) =>
  env.call(
    "PUT",
    "/settings",
    {
      defaultBackend: "local",
      backends: {
        [FAKE]: {
          ...defaultCloudBackendSettings(true),
          publicLinks: true,
          idleStopMinutes: 120,
          waitingStopMinutes: 120,
          ...patch,
        },
      },
      projects: {},
    },
    peer,
  );

describe("switching public links off closes open links (I-C)", () => {
  it("from any device, at once: the gate and the port", async () => {
    const id = await running();
    const { origin, cookie } = await linked(id);
    const box = env.boxOf(id);
    expect(fakeSandboxCloud.ports.has(box.name)).toBe(true);
    expect((await put({ publicLinks: false }, PHONE)).status).toBe(200);
    expect(fakeSandboxCloud.ports.has(box.name)).toBe(false);
    await expect(get(`${origin}/`, { cookie })).rejects.toThrow();
    expect((await state(id)).link).toBeNull();
    expect(box.state).toBe("running");
  });

  it("turning the backend off closes them too", async () => {
    const id = await running();
    await linked(id);
    expect((await put({ enabled: false }, PHONE)).status).toBe(200);
    expect(fakeSandboxCloud.ports.has(env.boxOf(id).name)).toBe(false);
    expect((await state(id)).link).toBeNull();
  });

  it("removing the backend's credential closes them first, while the provider can still answer", async () => {
    await env.call("PUT", `/settings/credentials/${FAKE_SANDBOX_TOKEN}`, { value: "a-test-token" });
    const id = await running();
    await linked(id);
    fakeSandboxCloud.calls = [];
    expect((await env.call("DELETE", `/settings/credentials/${FAKE_SANDBOX_TOKEN}`)).status).toBe(
      200,
    );
    expect(fakeSandboxCloud.ports.has(env.boxOf(id).name)).toBe(false);
    expect(fakeSandboxCloud.calls.some((c) => c.startsWith("closePort "))).toBe(true);
    expect((await state(id)).link).toBeNull();
  });

  it("a close that fails stops the sandbox, like any other close, and is tried again", async () => {
    const id = await running();
    await linked(id);
    const box = env.boxOf(id);
    fakeSandboxCloud.failClosePort = new Error("the provider timed out");
    expect((await put({ publicLinks: false })).status).toBe(200);
    expect(box.state).toBe("stopped");
    expect(env.notes(id)).toContain("link_stop");
    expect((await state(id)).link).not.toBeNull();
    fakeSandboxCloud.failClosePort = null;
    await env.sandboxes.publicLinks?.sweep();
    expect((await state(id)).link).toBeNull();
    expect(fakeSandboxCloud.ports.has(box.name)).toBe(false);
  });
});

describe("a link's lifetime (I-D)", () => {
  it("is 60 minutes by default, shown with the link, and the sweep revokes it when it is up", async () => {
    const id = await running();
    await linked(id);
    const now = await state(id);
    expect(now.maxMinutes).toBe(60);
    const link = now.link;
    expect(Date.parse(link?.expiresAt ?? "") - Date.parse(link?.createdAt ?? "")).toBe(60 * MIN);
    env.advance(59 * MIN);
    await env.sandboxes.publicLinks?.sweep();
    expect((await state(id)).link).not.toBeNull();
    env.advance(2 * MIN);
    await env.sandboxes.publicLinks?.sweep();
    expect((await state(id)).link).toBeNull();
    expect(fakeSandboxCloud.ports.has(env.boxOf(id).name)).toBe(false);
  });

  it("another device may shorten it (applied at once), never lengthen it", async () => {
    const id = await running();
    await linked(id);
    const longer = await put({ publicLinkMinutes: 120 }, PHONE);
    expect(longer.status).toBe(403);
    expect(longer.text).toMatch(/public preview links live/);
    env.advance(20 * MIN);
    expect((await put({ publicLinkMinutes: 15 }, PHONE)).status).toBe(200);
    expect((await state(id)).link).toBeNull();
    expect((await state(id)).maxMinutes).toBe(15);
  });
});

describe("only use keeps a sandbox with a link awake (I-D)", () => {
  it("requests through the link keep it running; once nobody can use it, the idle stop comes", async () => {
    const id = await running();
    expect((await put({ idleStopMinutes: 5, waitingStopMinutes: 5 })).status).toBe(200);
    const { origin, cookie } = await linked(id);
    const box = env.boxOf(id);
    const handle = () => env.server.services.devPreview.inSandboxes.handle(id);
    const use = async () => {
      expect((await get(`${origin}/`, { cookie })).status).toBe(200);
      await waitUntil(async () => {
        await env.server.services.devPreview.tick();
        return handle()?.gateUsedAt !== null;
      });
    };
    await env.lifecycle.tick();
    for (let step = 0; step < 3; step++) {
      await use();
      env.advance(4 * MIN);
      await env.lifecycle.tick();
      expect(box.state).toBe("running");
    }
    // Twelve minutes on, still running: used. Revoked, nobody can use it: it stops when idle.
    expect((await env.call("DELETE", `/sessions/${id}/public-link`)).status).toBe(200);
    await env.lifecycle.tick();
    env.advance(6 * MIN);
    await env.lifecycle.tick();
    expect(box.state).toBe("stopped");
    expect(env.notes(id)).toContain("idle_stop");
  });
});

describe("a port whose close failed doesn't come back with a resume (minor 12)", () => {
  it("is closed before the sandbox resumes, and the resume is refused while it can't be", async () => {
    const id = await running();
    await linked(id);
    const box = env.boxOf(id);
    fakeSandboxCloud.failClosePort = new Error("the provider timed out");
    expect((await env.call("DELETE", `/sessions/${id}/public-link`)).status).toBe(503);
    expect(box.state).toBe("stopped");
    // The provider keeps the port with the stopped sandbox.
    expect(fakeSandboxCloud.ports.has(box.name)).toBe(true);

    // A wake while the close still fails: refused, the sandbox stays stopped.
    fakeSandboxCloud.calls = [];
    await Promise.resolve(env.send(id, "carry on")).catch(() => undefined);
    expect(box.state).toBe("stopped");
    expect(fakeSandboxCloud.calls).not.toContain(`resume ${box.name}`);

    // Once the provider answers, the port is closed first, then the sandbox resumes.
    fakeSandboxCloud.failClosePort = null;
    fakeSandboxCloud.calls = [];
    await Promise.resolve(env.send(id, "carry on")).catch(() => undefined);
    await waitUntil(() => box.state === "running");
    const close = fakeSandboxCloud.calls.findIndex((c) => c.startsWith(`closePort ${box.name}`));
    const resume = fakeSandboxCloud.calls.indexOf(`resume ${box.name}`);
    expect(close).toBeGreaterThanOrEqual(0);
    expect(resume).toBeGreaterThan(close);
    expect(fakeSandboxCloud.ports.has(box.name)).toBe(false);
    expect((await state(id)).link).toBeNull();
  });
});
