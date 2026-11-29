import { readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import {
  defaultCloudBackendSettings,
  HardenLiveSandboxes,
  HardenSandboxBackendStatus,
  HardenSandboxesSettingsView,
  HardenSandboxesStatus,
  type SetHardenSandboxesSettings,
} from "@codeden/contracts";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { FAKE_SANDBOX_TOKEN, fakeSandboxCloud } from "../src/harden/sandboxes/drivers/fake";
import { HARDEN_SANDBOXES_FILE } from "../src/harden/sandboxes/settings-store";
import type { HardenSandboxService } from "../src/harden/sandboxes/wrapper";
import {
  createSandboxesEnv,
  FAKE,
  PHONE,
  SANDBOX_TOKEN,
  type SandboxesEnv,
} from "./support/harden-sandboxes-env";

/**
 * Settings › Sandboxes (cloud sandboxes phase C2, `docs/codeharden-cloud-sandboxes.md` §7): the
 * settings file, the backends' credentials in the keychain, the states the page shows and
 * what only this computer may change.
 */

let env: SandboxesEnv;
beforeEach(async () => {
  env = await createSandboxesEnv();
});
afterEach(() => env.close());

const settingsFile = () => join(env.home, HARDEN_SANDBOXES_FILE);
const view = async (peer?: string) =>
  HardenSandboxesSettingsView.parse((await env.call("GET", "/settings", undefined, peer)).body);
const stateOf = async () =>
  HardenSandboxesStatus.parse((await env.call("GET", "/status")).body).backends[0];

/** The page's request: the current settings with `fake` changed. */
async function request(
  fake: Partial<ReturnType<typeof defaultCloudBackendSettings>> = {},
  over: Partial<SetHardenSandboxesSettings> = {},
): Promise<SetHardenSandboxesSettings> {
  const current = await view();
  const settings = current.backends[0]?.settings ?? defaultCloudBackendSettings(true);
  return {
    defaultBackend: current.defaultBackend,
    backends: { [FAKE]: { ...settings, ...fake } },
    projects: Object.fromEntries(current.projects.map((p) => [p.projectId, p.settings])),
    ...over,
  };
}

describe("the page's settings", () => {
  it("shows Docker's place, the scripted backend on by default, and its credential unset", async () => {
    const shown = await view();
    expect(shown).toMatchObject({ remote: false, keychain: "memory", defaultBackend: "local" });
    expect(shown.defaultChoices.map((c) => c.backend)).toEqual(["local", "docker", FAKE]);
    expect(shown.backends).toHaveLength(1);
    expect(shown.backends[0]).toMatchObject({
      backend: FAKE,
      label: "Scripted sandboxes",
      settings: defaultCloudBackendSettings(true),
      credentials: [{ key: FAKE_SANDBOX_TOKEN, required: false, set: false }],
    });
    expect(shown.projects.map((p) => p.projectId)).toEqual([env.projectId]);

    const status = HardenSandboxesStatus.parse((await env.call("GET", "/status")).body);
    expect(status.docker).toMatchObject({
      limits: { cpus: 2, memoryMb: 4096 },
      networkPolicy: "none",
      status: { backend: "docker", available: false },
    });
    expect(status.backends[0]).toMatchObject({ backend: FAKE, state: "available" });
    expect(status.backends[0]?.testedAt).not.toBeNull();
  });

  it("are stored in the settings file, readable only by this user, and used by new sandboxes", async () => {
    const saved = await env.call(
      "PUT",
      "/settings",
      await request(
        {
          sizeId: "large",
          region: "local",
          idleStopMinutes: 30,
          extraHosts: [" Mirror.Example.com"],
        },
        {
          defaultBackend: FAKE,
          projects: { [env.projectId]: { network: "open", installScripts: "off" } },
        },
      ),
    );
    expect(saved.status).toBe(200);
    const stored = JSON.parse(readFileSync(settingsFile(), "utf8"));
    expect(stored).toMatchObject({
      defaultBackend: FAKE,
      backends: {
        [FAKE]: { sizeId: "large", idleStopMinutes: 30, extraHosts: ["mirror.example.com"] },
      },
      projects: { [env.projectId]: { network: "open", installScripts: "off" } },
    });
    if (process.platform !== "win32") expect(statSync(settingsFile()).mode & 0o777).toBe(0o600);

    const sandboxes = env.server.services.sandboxes as HardenSandboxService;
    const impl = await sandboxes.cloud.backend(FAKE);
    expect(impl?.placement(2, 4096)).toEqual({
      size: expect.objectContaining({ id: "large" }),
      region: "local",
    });

    // Back to no overrides: the project is dropped from the file.
    await env.call("PUT", "/settings", await request({}, { projects: {} }));
    expect(JSON.parse(readFileSync(settingsFile(), "utf8")).projects).toEqual({});
  });

  it.each([
    ["an extra host that isn't a plain hostname", { extraHosts: ["*.example.com"] }, 400],
    [
      "65 extra hosts",
      { extraHosts: Array.from({ length: 65 }, (_, i) => `h${i}.example.com`) },
      400,
    ],
    ["a region the backend doesn't have", { region: "mars-1" }, 400],
    ["a size the backend doesn't have", { sizeId: "huge" }, 400],
  ])("refuse %s, and store nothing", async (_what, fake, status) => {
    const res = await env.call("PUT", "/settings", await request(fake));
    expect(res.status).toBe(status);
    expect(() => readFileSync(settingsFile())).toThrow();
  });

  it("keep an archived project's overrides when the page saves without it, here and from another device", async () => {
    await env.call(
      "PUT",
      "/settings",
      await request(
        {},
        { projects: { [env.projectId]: { network: "open", installScripts: "on" } } },
      ),
    );
    env.server.services.projects.archive(env.projectId);
    expect((await view()).projects).toEqual([]);

    // An unrelated change, here and from another device (which may not loosen anything).
    expect(
      (await env.call("PUT", "/settings", await request({ idleStopMinutes: 20 }))).status,
    ).toBe(200);
    // Lowering the idle stop is open to another device (raising it is this computer's, M12).
    const phone = await env.call("PUT", "/settings", await request({ idleStopMinutes: 15 }), PHONE);
    expect(phone.status).toBe(200);
    expect(JSON.parse(readFileSync(settingsFile(), "utf8")).projects).toEqual({
      [env.projectId]: { network: "open", installScripts: "on" },
    });
  });

  it("refuse a project that doesn't exist and a default that can't run here", async () => {
    const project = await env.call(
      "PUT",
      "/settings",
      await request({}, { projects: { nope: { network: "open", installScripts: null } } }),
    );
    expect(project.status).toBe(404);
    const place = await env.call(
      "PUT",
      "/settings",
      await request({}, { defaultBackend: "vercel-sandbox" }),
    );
    expect(place.status).toBe(400);
  });
});

describe("each backend state the page shows", () => {
  it("off: refused for new sessions without asking the provider", async () => {
    await env.call("PUT", "/settings", await request({ enabled: false }));
    fakeSandboxCloud.calls = [];
    expect(await stateOf()).toMatchObject({
      state: "off",
      status: { code: "turned_off", reason: "Scripted sandboxes is turned off" },
    });
    const patched = await env.server.services.sandboxes
      .assertUsable(env.server.services.projects.get(env.projectId), FAKE)
      .catch((e: Error) => e.message);
    expect(patched).toBe("Scripted sandboxes is turned off. Turn it on in Settings › Sandboxes");
    expect(fakeSandboxCloud.calls).not.toContain("test");
  });

  it("not set up, signed out, available and a failed test", async () => {
    fakeSandboxCloud.acceptToken = "right-token";
    expect(await stateOf()).toMatchObject({
      state: "not_set_up",
      status: {
        code: "not_configured",
        reason: "Scripted sandboxes isn't set up: Test token isn't set",
      },
    });

    await env.call("PUT", `/settings/credentials/${FAKE_SANDBOX_TOKEN}`, { value: "wrong-token" });
    expect(await stateOf()).toMatchObject({ state: "signed_out", status: { code: "signed_out" } });

    await env.call("PUT", `/settings/credentials/${FAKE_SANDBOX_TOKEN}`, { value: "right-token" });
    expect(await stateOf()).toMatchObject({ state: "available", status: { available: true } });

    fakeSandboxCloud.status = {
      backend: FAKE,
      available: false,
      code: "detect_failed",
      version: null,
      reason: "The scripted provider can't be reached",
      fix: null,
    };
    // The last check is kept until a test asks again.
    expect((await stateOf())?.state).toBe("available");
    const tested = HardenSandboxBackendStatus.parse(
      (await env.call("POST", "/test", { backend: FAKE })).body,
    );
    expect(tested).toMatchObject({
      state: "failed",
      status: { reason: "The scripted provider can't be reached" },
    });

    const removed = await env.call("DELETE", `/settings/credentials/${FAKE_SANDBOX_TOKEN}`);
    expect(HardenSandboxesSettingsView.parse(removed.body).backends[0]?.credentials[0]?.set).toBe(
      false,
    );
    expect((await stateOf())?.state).toBe("not_set_up");
  });
});

describe("another device", () => {
  it("sees the page, tests a backend and lists sandboxes", async () => {
    expect((await view(PHONE)).remote).toBe(true);
    expect((await env.call("GET", "/status", undefined, PHONE)).status).toBe(200);
    expect((await env.call("POST", "/test", { backend: FAKE }, PHONE)).status).toBe(200);
    const listed = HardenLiveSandboxes.parse(
      (await env.call("GET", "/sandboxes", undefined, PHONE)).body,
    );
    expect(listed).toEqual({ remote: true, sandboxes: [], problems: [] });
  });

  it("can't set or remove a credential", async () => {
    const set = await env.call(
      "PUT",
      `/settings/credentials/${FAKE_SANDBOX_TOKEN}`,
      { value: "x-1" },
      PHONE,
    );
    expect(set.status).toBe(403);
    expect(set.body).toMatchObject({ error: { code: "this_computer_only" } });
    expect(await env.server.services.secrets.get(FAKE_SANDBOX_TOKEN)).toBeNull();

    await env.call("PUT", `/settings/credentials/${FAKE_SANDBOX_TOKEN}`, { value: "kept" });
    const removed = await env.call(
      "DELETE",
      `/settings/credentials/${FAKE_SANDBOX_TOKEN}`,
      undefined,
      PHONE,
    );
    expect(removed.status).toBe(403);
    expect(await env.server.services.secrets.get(FAKE_SANDBOX_TOKEN)).toBe("kept");
  });

  it.each([
    ["turn a backend on", { enabled: true }, {}],
    ["open a backend's network", { network: "open" as const }, {}],
    ["add a host to the list", { extraHosts: ["extra.example.com"] }, {}],
    ["open a project's network", {}, { network: "open" as const, installScripts: null }],
    ["turn a project's install scripts on", {}, { network: null, installScripts: "on" as const }],
  ])("can't %s, and nothing is stored", async (_what, fake, project) => {
    await env.call("PUT", "/settings", await request({ enabled: false }));
    const before = readFileSync(settingsFile(), "utf8");
    const body = await request(fake, {
      projects: Object.keys(project).length ? { [env.projectId]: project as never } : {},
    });
    const res = await env.call("PUT", "/settings", body, PHONE);
    expect(res.status).toBe(403);
    expect(res.body).toMatchObject({ error: { code: "this_computer_only" } });
    expect(readFileSync(settingsFile(), "utf8")).toBe(before);
  });

  it("can turn a backend off and change its sizes, caps and timeouts", async () => {
    const res = await env.call(
      "PUT",
      "/settings",
      await request({ enabled: false, concurrency: 2, idleStopMinutes: 5, sizeId: "large" }),
      PHONE,
    );
    expect(res.status).toBe(200);
    expect(HardenSandboxesSettingsView.parse(res.body).backends[0]?.settings).toMatchObject({
      enabled: false,
      concurrency: 2,
      idleStopMinutes: 5,
      sizeId: "large",
    });
  });
});

describe("a backend's credential", () => {
  const VALUE = "tok-SANDBOX-SECRET-4242";

  it("is never in the settings file, an answer, the log or the event log", async () => {
    const set = await env.call("PUT", `/settings/credentials/${FAKE_SANDBOX_TOKEN}`, {
      value: VALUE,
    });
    expect(set.status).toBe(200);
    expect(await env.server.services.secrets.get(FAKE_SANDBOX_TOKEN)).toBe(VALUE);
    await env.call("PUT", "/settings", await request({ idleStopMinutes: 20 }));

    const answers = [
      set.text,
      (await env.call("GET", "/settings")).text,
      (await env.call("GET", "/status")).text,
      (await env.call("POST", "/test", { backend: FAKE })).text,
      (await env.call("GET", "/sandboxes")).text,
      (await env.call("DELETE", `/settings/credentials/${FAKE_SANDBOX_TOKEN}`)).text,
    ];
    for (const text of answers) expect(text).not.toContain(VALUE);
    expect(readFileSync(settingsFile(), "utf8")).not.toContain(VALUE);
    expect(env.logs.join("\n")).not.toContain(VALUE);
    expect(env.logs).toContain("sandboxes: Scripted sandboxes: Test token set");
    const events = JSON.stringify(env.server.store.listAfter(0, 100_000));
    expect(events).not.toContain(VALUE);
  });

  it("can't be set, removed or listed through upstream's secrets routes", async () => {
    const api = (method: string, path: string, body?: unknown) =>
      fetch(`${env.server.url}/api${path}`, {
        method,
        headers: { authorization: `Bearer ${SANDBOX_TOKEN}`, "content-type": "application/json" },
        body: body === undefined ? undefined : JSON.stringify(body),
      });
    const set = await api("PUT", `/secrets/${FAKE_SANDBOX_TOKEN}`, { value: "through-upstream" });
    expect(set.status).toBe(400);
    expect(await env.server.services.secrets.get(FAKE_SANDBOX_TOKEN)).toBeNull();
    expect((await api("DELETE", `/secrets/${FAKE_SANDBOX_TOKEN}`)).status).toBe(400);
    const listed = (await (await api("GET", "/secrets")).json()) as { keys: { key: string }[] };
    expect(listed.keys.map((k) => k.key)).not.toContain(FAKE_SANDBOX_TOKEN);
    expect(listed.keys.map((k) => k.key)).toContain("github.token");
    // The page's own route, mounted under /api, takes it.
    const page = await api("PUT", `/harden/sandboxes/settings/credentials/${FAKE_SANDBOX_TOKEN}`, {
      value: "through-the-page",
    });
    expect(page.status).toBe(200);
  });

  it("is refused for a key no backend here asks for", async () => {
    const res = await env.call("PUT", "/settings/credentials/github.token", { value: "x" });
    expect(res.status).toBe(404);
    expect(await env.server.services.secrets.get("github.token")).toBeNull();
  });
});
