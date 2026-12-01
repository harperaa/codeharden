import { readdirSync, readFileSync, statSync } from "node:fs";
import { createServer, type IncomingHttpHeaders, request, type Server } from "node:http";
import { join } from "node:path";
import {
  defaultCloudBackendSettings,
  HARDEN_PUBLIC_LINK_REASONS,
  type HardenPublicLinkMade,
  type HardenPublicLinkState,
  type HardenPublicLinks,
  NO_CLOUD_USAGE,
} from "@codeden/contracts";
import { portIsFree } from "@codeden/providers";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { DEFAULT_FAKE_CAPABILITIES, fakeSandboxCloud } from "../src/harden/sandboxes/drivers/fake";
import { PublicLinks } from "../src/harden/sandboxes/public-links";
import { createLifecycleEnv, type LifecycleEnv } from "./support/harden-lifecycle-env";
import { PHONE } from "./support/harden-sandboxes-env";
import { waitUntil } from "./support/harness";
import { runThisMonth } from "./support/month-run";
import {
  devPreviewCaller,
  type SandboxPreviewSeam,
  sandboxPreviewSeam,
} from "./support/sandbox-preview-seam";

/**
 * Cloud sandboxes phase C9: a public link to a dev preview in a sandbox, made only by a person on
 * this computer, behind the runner's token gate, closed with the preview, the sandbox and on
 * demand, and failing closed. The scripted backend's runner is the real one in this process; its
 * gate is real (loopback sockets), its preview processes scripted, and a real HTTP server on the
 * preview's port stands in for the dev server.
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
  // Real servers listen on the preview's port: ports of its own, away from the other link suites'
  // (fake public ports from 43140, final C9 from 43160, fixes from 43180), and free on this host.
  seam = sandboxPreviewSeam({
    portIsFree: async (port) => port >= 43120 && port < 43140 && (await portIsFree(port)),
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
  devServer?.close();
  await env.close();
  seam.detach();
});

interface Answer {
  status: number;
  headers: IncomingHttpHeaders;
  body: string;
}

function get(url: string, headers: Record<string, string> = {}): Promise<Answer> {
  return new Promise((resolve, reject) => {
    const req = request(url, { headers, agent: false }, (res) => {
      let body = "";
      res.on("data", (c) => {
        body += c;
      });
      res.on("end", () => resolve({ status: res.statusCode ?? 0, headers: res.headers, body }));
    });
    req.on("error", reject);
    req.end();
  });
}

const cookieOf = (a: Answer) => (a.headers["set-cookie"]?.[0] ?? "").split(";")[0] ?? "";

/** A session in a scripted sandbox with its preview running, a real server on its port. */
async function running(): Promise<{ id: string; port: number }> {
  const id = await env.started();
  seam.attach(env.boxOf(id).home);
  expect((await preview("PUT", `/projects/${env.projectId}`, SETTINGS)).status).toBe(200);
  expect((await preview("POST", `/sessions/${id}/start`)).status).toBe(200);
  await waitUntil(() => seam.running().length > 0);
  const port = Number(seam.running().at(-1)?.spec.env.PORT);
  devServer = createServer((_req, res) => res.end("the dev server"));
  // A port taken after all fails here, not as a timeout.
  await new Promise<void>((resolve, reject) => {
    devServer?.once("error", reject);
    devServer?.listen(port, "127.0.0.1", resolve);
  });
  seam.listening.add(port);
  await waitUntil(async () => {
    await env.server.services.devPreview.tick();
    return (await preview("GET", `/sessions/${id}`)).body.status === "running";
  });
  return { id, port };
}

const make = (id: string, peer?: string) =>
  env.call("POST", `/sessions/${id}/public-link`, { confirm: true }, peer);
const state = async (id: string, peer?: string) =>
  (await env.call("GET", `/sessions/${id}/public-link`, undefined, peer))
    .body as HardenPublicLinkState;

/** Every file under `dir`, as text. */
function filesOf(dir: string): string[] {
  const out: string[] = [];
  for (const name of readdirSync(dir)) {
    const path = join(dir, name);
    const info = statSync(path, { throwIfNoEntry: false });
    if (info?.isDirectory()) out.push(...filesOf(path));
    else if (info?.isFile() && info.size < 64 * 1024 * 1024) out.push(readFileSync(path, "latin1"));
  }
  return out;
}

describe("a public preview link", () => {
  it("is shown once, opens the preview only through the gate, and revoke closes it", async () => {
    const { id, port } = await running();
    const before = await state(id);
    expect(before).toMatchObject({ available: true, reason: null, link: null });

    const res = await make(id);
    expect(res.status).toBe(200);
    const made = res.body as HardenPublicLinkMade;
    const url = new URL(made.url);
    const token = url.searchParams.get("t") ?? "";
    expect(token).toMatch(/^[A-Za-z0-9_-]{43}$/);
    // Only the gate's port is open at the provider, never the dev server's.
    const gatePort = Number(url.port);
    const box = env.boxOf(id);
    expect(fakeSandboxCloud.ports.get(box.name)).toEqual([gatePort]);
    expect(gatePort).not.toBe(port);
    expect(made.state.link).toMatchObject({ sessionId: id, backend: "fake-sandbox" });

    // Without the token or a cookie: 401. With the token: a cookie, then the preview.
    expect((await get(`${url.origin}/`)).status).toBe(401);
    const traded = await get(made.url);
    expect(traded.status).toBe(303);
    const cookie = cookieOf(traded);
    const page = await get(`${url.origin}/`, { cookie });
    expect(page.body).toBe("the dev server");
    expect((await get(made.url)).status).toBe(401);

    // After this the app shows when it was made and Revoke, never the link again.
    const later = await state(id);
    expect(JSON.stringify(later)).not.toContain(token);
    expect(JSON.stringify(later)).not.toContain(String(gatePort));
    const listed = (await env.call("GET", "/public-links")).body as HardenPublicLinks;
    expect(listed.links.map((l) => l.sessionId)).toEqual([id]);

    // The token is in no log, event, journal, file of the server's home or the sandbox's.
    expect(env.logs.join("\n")).not.toContain(token);
    for (const text of [...filesOf(env.home), ...filesOf(box.home)]) {
      expect(text.includes(token)).toBe(false);
    }

    const revoked = await env.call("DELETE", `/sessions/${id}/public-link`);
    expect(revoked.status).toBe(200);
    expect((revoked.body as HardenPublicLinkState).link).toBeNull();
    expect(fakeSandboxCloud.ports.has(box.name)).toBe(false);
    await expect(get(`${url.origin}/`, { cookie })).rejects.toThrow();
  });

  it("a new link revokes the old one; a stopped preview's link stops working", async () => {
    const { id } = await running();
    const first = (await make(id)).body as HardenPublicLinkMade;
    const second = (await make(id)).body as HardenPublicLinkMade;
    await expect(get(first.url)).rejects.toThrow();
    const cookie = cookieOf(await get(second.url));
    expect(cookie).not.toBe("");
    const origin = new URL(second.url).origin;
    expect((await get(`${origin}/`, { cookie })).status).toBe(200);

    expect((await preview("POST", `/sessions/${id}/stop`)).status).toBe(200);
    await waitUntil(() => !fakeSandboxCloud.ports.has(env.boxOf(id).name));
    await expect(get(`${origin}/`, { cookie })).rejects.toThrow();
    expect((await state(id)).link).toBeNull();
  });

  it("dies with the sandbox's stop, and doesn't keep it running at the spending cap", async () => {
    const { id } = await running();
    const made = (await make(id)).body as HardenPublicLinkMade;
    const cookie = cookieOf(await get(made.url));
    const box = env.boxOf(id);
    // Over the cap: a preview (and its link) is no reason to keep paying.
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
    await env.settings({ monthlyCapUsd: 1 });
    await env.lifecycle.tick();
    expect(box.state).toBe("stopped");
    await waitUntil(() => !fakeSandboxCloud.ports.has(box.name));
    await expect(get(`${new URL(made.url).origin}/`, { cookie })).rejects.toThrow();
    expect((await state(id)).link).toBeNull();
  });

  it("a close the provider can't confirm stops the sandbox, and is tried again", async () => {
    const { id } = await running();
    await make(id);
    const box = env.boxOf(id);
    fakeSandboxCloud.failClosePort = new Error("the provider timed out");
    const res = await env.call("DELETE", `/sessions/${id}/public-link`);
    expect(res.status).toBe(503);
    expect(res.text).toMatch(/couldn't be confirmed closed/);
    expect(box.state).toBe("stopped");
    expect(env.notes(id)).toContain("link_stop");
    // Still listed until the provider confirms; the next sweep does.
    expect((await state(id)).link).not.toBeNull();
    fakeSandboxCloud.failClosePort = null;
    await env.sandboxes.publicLinks?.sweep();
    expect((await state(id)).link).toBeNull();
    expect(fakeSandboxCloud.ports.has(box.name)).toBe(false);
  });

  it("a restart closes the ports a crash left open", async () => {
    const { id } = await running();
    await make(id);
    const box = env.boxOf(id);
    // The next server run knows the record (names and a port), not the preview's run.
    const next = new PublicLinks({
      sandboxes: env.sandboxes,
      session: (s) => env.server.services.sessionRepo.find(s)?.session,
      preview: () => undefined,
      runner: (s) => env.server.services.runners.forSession(s),
      stop: async () => undefined,
      now: () => env.now(),
    });
    expect(next.list().links.map((l) => l.sessionId)).toEqual([id]);
    await next.sweep();
    expect(fakeSandboxCloud.ports.has(box.name)).toBe(false);
    expect(next.list().links).toEqual([]);
  });
});

describe("who may make one", () => {
  it("never another device: neither the link nor the setting that allows it", async () => {
    const { id } = await running();
    const remote = await make(id, PHONE);
    expect(remote.status).toBe(403);
    expect((await state(id, PHONE)).reason).toBe(HARDEN_PUBLIC_LINK_REASONS.remote);
    expect(fakeSandboxCloud.ports.size).toBe(0);

    const body = (publicLinks: boolean) => ({
      defaultBackend: "local",
      backends: {
        "fake-sandbox": { ...defaultCloudBackendSettings(true), publicLinks },
      },
      projects: {},
    });
    await env.settings({ publicLinks: false });
    const put = await env.call("PUT", "/settings", body(true), PHONE);
    expect(put.status).toBe(403);
    expect(put.text).toMatch(/public preview links/);
    expect((await state(id)).reason).toBe(HARDEN_PUBLIC_LINK_REASONS.notAllowed);
    expect((await make(id)).status).toBe(409);
    // Turning it off is fine from anywhere.
    await env.settings({ publicLinks: true });
    expect((await env.call("PUT", "/settings", body(false), PHONE)).status).toBe(200);
  });

  it("never for a backend without public ports, nor factory or automation sessions", async () => {
    const { id } = await running();
    fakeSandboxCloud.capabilities = DEFAULT_FAKE_CAPABILITIES;
    expect((await state(id)).reason).toBe(HARDEN_PUBLIC_LINK_REASONS.notAvailable);
    fakeSandboxCloud.capabilities = {
      ...DEFAULT_FAKE_CAPABILITIES,
      publicPorts: { max: 2, providerAuth: false },
    };
    for (const startedBy of [{ kind: "automation" }, { kind: "pm" }] as const) {
      const links = new PublicLinks({
        sandboxes: env.sandboxes,
        session: (s) => {
          const found = env.server.services.sessionRepo.find(s)?.session;
          return found && { ...found, startedBy };
        },
        preview: (s) => env.server.services.devPreview.inSandboxes.handle(s),
        runner: (s) => env.server.services.runners.forSession(s),
        stop: async () => undefined,
        now: () => env.now(),
      });
      expect((await links.state(id, false)).reason).toBe(HARDEN_PUBLIC_LINK_REASONS.notPerson);
      await expect(links.make(id, false)).rejects.toMatchObject({ status: 409 });
    }
    expect(fakeSandboxCloud.ports.size).toBe(0);
  });

  it("no agent tool makes one, and a gate the runner is asked for opens nothing at the provider", async () => {
    const { id, port } = await running();
    const token = env.server.services.mcpTokens.mint({
      role: "agent",
      sessionId: id,
      projectId: env.projectId,
    });
    const client = new Client({ name: "test", version: "0.0.0" });
    await client.connect(
      new StreamableHTTPClientTransport(new URL(`${env.server.url}/mcp`), {
        requestInit: { headers: { Authorization: `Bearer ${token}` } },
      }),
    );
    try {
      const names = (await client.listTools()).tools.map((t) => t.name);
      expect(names.length).toBeGreaterThan(0);
      expect(
        names.filter((n) => /public|expose|open_port|token_gate|preview_link/i.test(n)),
      ).toEqual([]);
      const result = await client
        .callTool({ name: "make_public_link", arguments: { sessionId: id } })
        .catch((error: unknown) => ({ isError: true, error }));
      expect(result.isError).toBe(true);
    } finally {
      await client.close();
    }
    // Something in the sandbox asks its runner for a gate itself: it opens there, as anything
    // in the sandbox could, but no port opens at the provider and the app lists no link.
    const record = env.server.runners.list().find((r) => r.sessionId === id);
    const runner = env.sandboxes.hub.client(record?.id as string);
    const state0 = env.server.services.devPreview.inSandboxes.handle(id);
    await runner?.request({
      name: "harden.gate.open",
      sessionId: id,
      run: state0?.runId ?? "",
      port,
      digest: "0".repeat(64),
      listen: "loopback",
    });
    expect(fakeSandboxCloud.ports.size).toBe(0);
    expect(((await env.call("GET", "/public-links")).body as HardenPublicLinks).links).toEqual([]);
  });
});
