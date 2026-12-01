import { createServer, request, type Server } from "node:http";
import {
  HARDEN_PUBLIC_LINK_REASONS,
  type HardenPublicLinkMade,
  type HardenPublicLinkState,
} from "@codeden/contracts";
import { portIsFree } from "@codeden/providers";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { DEFAULT_FAKE_CAPABILITIES, fakeSandboxCloud } from "../src/harden/sandboxes/drivers/fake";
import { createLifecycleEnv, type LifecycleEnv } from "./support/harden-lifecycle-env";
import { waitUntil } from "./support/harness";
import {
  devPreviewCaller,
  type SandboxPreviewSeam,
  sandboxPreviewSeam,
} from "./support/sandbox-preview-seam";

/**
 * The scripted backend's public ports option (`FakeSandboxCloud.allowPublicPorts`), which a local
 * trial switches on: off by default ("can't open a public port"); on, a public link made through
 * the real service is a loopback address in front of the runner's real token gate.
 */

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
let devServer: Server | null;

beforeEach(async () => {
  env = await createLifecycleEnv();
  // Real servers listen on the preview's port: ports of its own, away from the other link suites'
  // (public link from 43120, final C9 from 43160, fixes from 43180), and free on this host.
  seam = sandboxPreviewSeam({
    portIsFree: async (port) => port >= 43140 && port < 43160 && (await portIsFree(port)),
  });
  devServer = null;
  await env.settings({ publicLinks: true, idleStopMinutes: 120, waitingStopMinutes: 120 });
});
afterEach(async () => {
  devServer?.close();
  await env.close();
  seam.detach();
});

function status(url: string): Promise<number> {
  return new Promise((resolve, reject) => {
    const req = request(url, { agent: false }, (res) => {
      res.resume();
      res.on("end", () => resolve(res.statusCode ?? 0));
    });
    req.on("error", reject);
    req.end();
  });
}

/** A session in a scripted sandbox whose preview runs, a real server on its port. */
async function running(): Promise<string> {
  const preview = devPreviewCaller(env.server.services);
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
  return id;
}

describe("the scripted backend's public ports option", () => {
  it("is off by default", async () => {
    expect(fakeSandboxCloud.capabilities.publicPorts.max).toBe(0);
    const id = await running();
    const state = (await env.call("GET", `/sessions/${id}/public-link`))
      .body as HardenPublicLinkState;
    expect(state).toMatchObject({
      available: false,
      reason: HARDEN_PUBLIC_LINK_REASONS.notAvailable,
    });
  });

  it("on, a link is a loopback address whose gate refuses a request without the token", async () => {
    fakeSandboxCloud.allowPublicPorts();
    expect(fakeSandboxCloud.capabilities).toEqual({
      ...DEFAULT_FAKE_CAPABILITIES,
      publicPorts: { max: 1, providerAuth: false },
    });
    const id = await running();
    const res = await env.call("POST", `/sessions/${id}/public-link`, { confirm: true });
    expect(res.status).toBe(200);
    const url = new URL((res.body as HardenPublicLinkMade).url);
    expect(url.protocol).toBe("http:");
    expect(url.hostname).toBe("127.0.0.1");
    expect(fakeSandboxCloud.ports.get(env.boxOf(id).name)).toEqual([Number(url.port)]);
    expect(await status(`${url.origin}/`)).toBe(401);
    expect(await status(url.href)).toBe(303);
  });
});
