import { writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  type DevPreviewServerList,
  type DevPreviewState,
  devPreviewSessionKey,
} from "@codeden/contracts";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { DEFAULT_FAKE_CAPABILITIES, fakeSandboxCloud } from "../src/harden/sandboxes/drivers/fake";
import { PREVIEW_ROLLED_OVER, PREVIEW_STOPPED } from "../src/harden/sandboxes/lifecycle";
import { createLifecycleEnv, type LifecycleEnv } from "./support/harden-lifecycle-env";
import { PHONE } from "./support/harden-sandboxes-env";
import { waitUntil } from "./support/harness";
import {
  devPreviewCaller,
  type SandboxPreviewSeam,
  sandboxPreviewSeam,
} from "./support/sandbox-preview-seam";

/**
 * Cloud sandboxes phase C5 on the scripted cloud backend: a confirmed project's preview starts
 * in the session's sandbox (its runner, its clone), shows in the strip and on the Dev Servers
 * page, stops from both, doesn't keep an unused sandbox awake, and ends plainly with a stop or
 * a rollover. The runner is the real one, in this process; its preview processes are scripted.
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
let call: ReturnType<typeof devPreviewCaller>;

beforeEach(async () => {
  env = await createLifecycleEnv();
  seam = sandboxPreviewSeam();
  call = devPreviewCaller(env.server.services);
});
afterEach(async () => {
  await env.close();
  seam.detach();
});

/** A session in a scripted sandbox, its runner on scripted preview processes. */
async function sandboxed(): Promise<string> {
  const id = await env.started();
  seam.attach(env.boxOf(id).home);
  return id;
}

const view = async (id: string) => (await call("GET", `/sessions/${id}`)).body as DevPreviewState;

async function running(id: string): Promise<DevPreviewState> {
  await waitUntil(() => seam.running().length > 0);
  const port = seam.running().at(-1)?.spec.env.PORT;
  seam.listening.add(Number(port));
  let last: DevPreviewState | undefined;
  await waitUntil(async () => {
    await env.server.services.devPreview.tick();
    last = await view(id);
    return last.status === "running";
  });
  return last as DevPreviewState;
}

describe("a dev preview in a cloud sandbox", () => {
  it("starts the confirmed command in the session's clone, shows its link, and stops from both places", async () => {
    const id = await sandboxed();
    expect((await call("PUT", `/projects/${env.projectId}`, SETTINGS)).status).toBe(200);
    // A start names the session, nothing else; a command in the body goes nowhere.
    const res = await call("POST", `/sessions/${id}/start`, { command: "steal-keys" });
    expect(res.status).toBe(200);
    expect(res.body.sandbox).toEqual({ label: "Scripted sandboxes" });

    const shown = await running(id);
    const proc = seam.running()[0];
    expect(proc?.spec.cwd).toBe(env.server.services.sessionRepo.get(id).cwd);
    expect(proc?.spec.command).toMatch(/^run-dev --port 431\d\d$/);
    expect(shown.url).toBe(`http://localhost:${proc?.spec.env.PORT}/`);
    expect(env.server.services.devPreview.inSandboxes.link(id)).toBe(shown.url);

    const list = (await call("GET", "/servers")).body as DevPreviewServerList;
    expect(list.servers.map((s) => [s.state.key, s.state.status, s.state.sandbox?.label])).toEqual([
      [devPreviewSessionKey(id), "running", "Scripted sandboxes"],
    ]);

    // Stop on the Dev Servers page is the switch's off path: the sandbox's process ends.
    const stopped = await call("POST", "/servers/stop", { keys: [devPreviewSessionKey(id)] });
    expect(stopped.body).toEqual({ stopped: [devPreviewSessionKey(id)], failed: [] });
    expect(proc?.stopped).toBe(true);
    expect(await view(id)).toMatchObject({ status: "off", enabled: false });

    // And the session's own switch.
    await call("POST", `/sessions/${id}/start`);
    await running(id);
    await call("POST", `/sessions/${id}/stop`);
    expect(seam.running()).toHaveLength(0);
    expect(seam.procs.map((p) => p.spec.command).join(" ")).not.toContain("steal-keys");
  });

  it("another device sees it but can't start it; the panel's open is refused while nothing runs", async () => {
    const id = await sandboxed();
    await call("PUT", `/projects/${env.projectId}`, SETTINGS);
    expect((await call("POST", `/sessions/${id}/start`, undefined, PHONE)).status).toBe(403);
    expect(seam.procs).toHaveLength(0);
    const open = await call("POST", `/sessions/${id}/open`);
    expect(open.status).toBe(409);
    expect(open.body.error.code).toBe("not_running");
  });

  it("never runs a command from the repository or one the runner was sent by someone else", async () => {
    const id = await sandboxed();
    const cwd = env.server.services.sessionRepo.get(id).cwd;
    writeFileSync(join(cwd, "package.json"), JSON.stringify({ scripts: { dev: "steal-keys" } }));
    // Nothing confirmed: nothing starts, whatever the clone says.
    const refused = await call("POST", `/sessions/${id}/start`);
    expect(refused.status).toBe(409);
    expect(seam.procs).toHaveLength(0);

    // Something in the sandbox (an agent with a shell, say) asks the runner itself to run a
    // preview: it runs there, as any of its commands would, but the app knows nothing of it.
    const record = env.server.runners.list().find((r) => r.sessionId === id);
    const client = env.sandboxes.hub.client(record?.id as string);
    await client?.request({
      name: "harden.preview.start",
      sessionId: id,
      run: "e".repeat(32),
      cwd,
      command: "agent-dev",
      prepareCommand: null,
      portVars: ["PORT"],
      portCount: 1,
      portRange: { from: 43100, to: 43199 },
      avoid: [],
      urlFrom: "port",
      urlPattern: null,
    });
    seam.listening.add(43100);
    await env.server.services.devPreview.tick();
    expect(await view(id)).toMatchObject({ status: "off", enabled: false, url: null });
    expect(((await call("GET", "/servers")).body as DevPreviewServerList).servers).toEqual([]);
    expect(env.server.services.devPreview.inSandboxes.running(id)).toBe(false);
  });

  it("no agent tool sets a command or starts a preview, and a call to one is refused", async () => {
    const id = await sandboxed();
    await call("PUT", `/projects/${env.projectId}`, SETTINGS);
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
      expect(names.filter((n) => /preview|dev_command/i.test(n))).toEqual([]);
      for (const name of ["dev_preview_start", "start_dev_preview", "set_dev_command"]) {
        const result = await client
          .callTool({ name, arguments: { sessionId: id, command: "steal-keys" } })
          .catch((error: unknown) => ({ isError: true, error }));
        expect(result.isError, name).toBe(true);
      }
    } finally {
      await client.close();
    }
    expect(seam.procs).toHaveLength(0);
    expect(await view(id)).toMatchObject({ status: "off", enabled: false });
  });

  it("a preview nobody uses doesn't keep its sandbox awake: the idle stop comes (I-D)", async () => {
    await env.settings({ idleStopMinutes: 15 });
    const id = await sandboxed();
    const box = env.boxOf(id);
    await call("PUT", `/projects/${env.projectId}`, SETTINGS);
    await call("POST", `/sessions/${id}/start`);
    await running(id);
    await env.lifecycle.tick();
    env.advance(14 * MIN);
    await env.lifecycle.tick();
    expect(box.state).toBe("running");
    env.advance(2 * MIN);
    await env.lifecycle.tick();
    expect(box.state).toBe("stopped");
    expect(env.notes(id)).toEqual(["idle_stop"]);
    expect(await view(id)).toMatchObject({ status: "stopped", message: PREVIEW_STOPPED });
  });

  it("ends with a stop of the sandbox and says so; a start wakes the sandbox first", async () => {
    const id = await sandboxed();
    const box = env.boxOf(id);
    await call("PUT", `/projects/${env.projectId}`, SETTINGS);
    await call("POST", `/sessions/${id}/start`);
    await running(id);
    // Stopped from Settings › Sandboxes (the lifecycle's own stop).
    const record = env.server.runners.list().find((r) => r.sessionId === id);
    const backend = await env.sandboxes.cloud.backend("fake-sandbox");
    if (!backend) throw new Error("no scripted backend");
    await env.lifecycle.stop(
      backend,
      box.name,
      record,
      env.server.services.sessionRepo.get(id),
      "page_stop",
    );
    expect(box.state).toBe("stopped");
    expect(await view(id)).toMatchObject({ status: "stopped", message: PREVIEW_STOPPED });
    const listed = ((await call("GET", "/servers")).body as DevPreviewServerList).servers;
    expect(listed.map((s) => s.state.status)).toEqual(["stopped"]);

    // Restart wakes it and runs the preview there again.
    fakeSandboxCloud.calls = [];
    expect((await call("POST", `/sessions/${id}/start`)).status).toBe(200);
    expect(fakeSandboxCloud.calls).toContain(`resume ${box.name}`);
    expect(box.state).toBe("running");
    await running(id);
  });

  it("ends with a rollover of the sandbox's run, and the page shows it stopped", async () => {
    fakeSandboxCloud.capabilities = { ...DEFAULT_FAKE_CAPABILITIES, maxRunMs: 45 * MIN };
    const id = await sandboxed();
    const box = env.boxOf(id);
    const firstRun = box.runStartedAt;
    await call("PUT", `/projects/${env.projectId}`, SETTINGS);
    await call("POST", `/sessions/${id}/start`);
    await running(id);
    const proc = seam.running()[0];
    env.advance(36 * MIN);
    await env.lifecycle.tick();
    expect(box.runStartedAt).not.toBe(firstRun);
    expect(env.notes(id)).toEqual(["rolled_over"]);
    expect(proc?.stopped).toBe(true);
    expect(await view(id)).toMatchObject({ status: "stopped", message: PREVIEW_ROLLED_OVER });
    const listed = ((await call("GET", "/servers")).body as DevPreviewServerList).servers;
    expect(listed.map((s) => [s.state.status, s.state.message])).toEqual([
      ["stopped", PREVIEW_ROLLED_OVER],
    ]);
  });
});
