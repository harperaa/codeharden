import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  HardenPlacements,
  HardenSignInStopped,
  HardenSignInTest,
  HardenSignInView,
} from "@codeden/contracts";
import { agentEnv } from "@codeden/providers";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { FAKE_SANDBOX_USER_HOME, fakeSandboxCloud } from "../src/harden/sandboxes/drivers/fake";
import {
  claimSignInTest,
  SIGN_IN_TEST_WINDOW_MS,
  SIGN_IN_TESTS_PER_WINDOW,
} from "../src/harden/sandboxes/sign-in/test-gate";
import { createLifecycleEnv, type LifecycleEnv } from "./support/harden-lifecycle-env";
import { FAKE, PHONE } from "./support/harden-sandboxes-env";
import {
  FAKE_KEY,
  FAKE_KEY_PRINT,
  filesHolding,
  recordOf,
  replies,
  setFakeKey,
  watchCommands,
} from "./support/harden-sign-in-env";
import { waitUntil } from "./support/harness";

/**
 * Provider sign-in for sandboxes (cloud sandboxes phase C6, design §9.2) on the scripted cloud
 * backend, with the keyed Fake: a provider that reads its key from its own environment. Its key
 * is stored on the Sandboxes page, reaches the sandbox's runner over the link into memory only,
 * and nowhere else; without one the picker and the server refuse the start.
 */

const MIN = 60_000;
let env: LifecycleEnv;
let watch: ReturnType<typeof watchCommands>;
beforeEach(async () => {
  env = await createLifecycleEnv();
  watch = watchCommands();
});
afterEach(async () => {
  watch.restore();
  await env.close();
});

const keyed = { provider: "fake-keyed" };
const placeOf = async () => {
  const res = await env.call(
    "GET",
    `/placements?projectId=${env.projectId}&provider=fake-keyed&role=agent`,
  );
  return HardenPlacements.parse(res.body).placements.find((p) => p.backend === FAKE);
};
const signIn = async (peer?: string) =>
  HardenSignInView.parse((await env.call("GET", "/sign-in", undefined, peer)).body);
const row = async (provider: string) =>
  (await signIn()).providers.find((p) => p.provider === provider);

describe("a provider that needs a key", () => {
  it("starts in a sandbox only once its key is stored; without one the picker and the server refuse it", async () => {
    expect(await placeOf()).toMatchObject({
      available: false,
      code: "needs_credentials",
      reason: "Fake (keyed) has no sign-in for sandboxes yet",
      fix: "Add one under Settings › Sandboxes › Provider sign-in",
      fixPage: "sandboxes",
    });
    await expect(env.start(keyed)).rejects.toMatchObject({
      status: 400,
      code: "sandbox_credentials_unavailable",
    });
    expect(fakeSandboxCloud.calls.filter((c) => c.startsWith("create "))).toEqual([]);

    expect((await setFakeKey(env)).status).toBe(200);
    expect(await placeOf()).toMatchObject({ available: true, code: "ok" });
    const id = await env.started(keyed);
    // The provider got the key in its own environment: it prints the key's fingerprint.
    expect(replies(env, id).at(-1)).toBe(`Echo: work [key ${FAKE_KEY_PRINT}]`);
  });

  it("is set, chosen and removed on this computer only", async () => {
    expect((await setFakeKey(env, FAKE_KEY, PHONE)).status).toBe(403);
    expect((await row("fake-keyed"))?.options[0]?.set).toBe(false);
    expect((await setFakeKey(env)).status).toBe(200);
    const phone = await signIn(PHONE);
    expect(phone.remote).toBe(true);
    expect(phone.providers.find((p) => p.provider === "fake-keyed")?.using).toBe("api-key");
    const use = await env.call("PUT", "/sign-in/claude/use", { use: "api-key" }, PHONE);
    expect(use.status).toBe(403);
    const removed = await env.call(
      "DELETE",
      "/sign-in/fake-keyed/options/api-key",
      undefined,
      PHONE,
    );
    expect(removed.status).toBe(403);
    expect(JSON.stringify(await signIn())).not.toContain(FAKE_KEY);
  });
});

describe("delivery over the link", () => {
  it("sends only the session's own provider's key, first on the link, before any session starts", async () => {
    await setFakeKey(env);
    const keyedId = await env.started(keyed);
    const plainId = await env.started({ provider: "fake" });
    const keyedRecord = recordOf(env, keyedId)?.id as string;
    const plainRecord = recordOf(env, plainId)?.id as string;
    const toKeyed = watch.sent.filter((s) => s.recordId === keyedRecord);
    const toPlain = watch.sent.filter((s) => s.recordId === plainRecord);
    expect(toKeyed).toHaveLength(1);
    expect(toKeyed[0]?.providers).toEqual({ "fake-keyed": { FAKE_KEYED_API_KEY: FAKE_KEY } });
    // The plain Fake needs none: its sandbox gets none, and nobody else's.
    expect(toPlain).toHaveLength(1);
    expect(toPlain[0]?.providers).toEqual({});
    // The credentials are the first command on the link: nothing reached the runner before.
    expect(toKeyed[0]?.before).toEqual([]);
    const order = watch.namesFor(keyedRecord);
    expect(order.indexOf("harden.credentials")).toBeLessThan(order.indexOf("runner.configure"));
    expect(order.indexOf("harden.credentials")).toBeLessThan(order.indexOf("session.start"));
  });

  it("stops sending a removed key on the next link, and the page names the sandboxes that hold it", async () => {
    await setFakeKey(env);
    await env.settings({ idleStopMinutes: 15 });
    const id = await env.started(keyed);
    const box = env.boxOf(id);
    const holding = await row("fake-keyed");
    expect(holding?.holders).toEqual([{ backend: FAKE, name: box.name, sessionId: id }]);

    const removed = await env.call("DELETE", "/sign-in/fake-keyed/options/api-key");
    expect(removed.status).toBe(200);
    // Still running: its runner keeps what it was sent until it stops, and the page says so.
    const after = (await row("fake-keyed")) as NonNullable<Awaited<ReturnType<typeof row>>>;
    expect(after.options[0]?.set).toBe(false);
    expect(after.holders).toHaveLength(1);
    expect(after.reason).toBe("Fake (keyed) has no sign-in for sandboxes yet");

    // "Stop sandboxes using it": the sandbox stops (its disk is kept) and its memory is gone.
    const stopped = await env.call("POST", "/sign-in/fake-keyed/stop-sandboxes");
    expect(HardenSignInStopped.parse(stopped.body).stopped).toEqual([
      { backend: FAKE, name: box.name, sessionId: id },
    ]);
    expect(box.state).toBe("stopped");
    expect((await row("fake-keyed"))?.holders).toEqual([]);

    // The next link (a message wakes it) sends no key: the provider can't open without one.
    const before = watch.sent.length;
    await env.send(id, "after removal").catch(() => undefined);
    await waitUntil(() => watch.sent.length > before);
    expect(watch.sent.at(-1)?.providers).toEqual({});
  });

  it("is never kept anywhere but the runner's memory", async () => {
    // A setup command that runs in the clone, as a terminal or a dev preview would, with the
    // environment every process the runner starts for the person's work gets.
    await setFakeKey(env);
    const id = await env.started(keyed);
    const box = env.boxOf(id);
    const session = env.server.services.sessionRepo.get(id);
    // Not in the runner's own environment, so not in what terminals, setup commands and dev
    // previews inherit (`agentEnv` over `process.env`, the same in-process runner).
    expect(Object.values(process.env)).not.toContain(FAKE_KEY);
    expect(Object.values(agentEnv())).not.toContain(FAKE_KEY);
    expect(JSON.stringify(agentEnv({ TERM: "xterm-256color" }))).not.toContain(FAKE_KEY);
    // Not in an event, the journal, a log, a settings file or the sandbox's creation.
    expect(filesHolding(env.home, FAKE_KEY)).toEqual([]);
    expect(env.logs.join("\n")).not.toContain(FAKE_KEY);
    expect(JSON.stringify(env.server.store.listAfter(0, 100_000))).not.toContain(FAKE_KEY);
    expect(JSON.stringify(box.spec)).not.toContain(FAKE_KEY);
    expect(fakeSandboxCloud.calls.join("\n")).not.toContain(FAKE_KEY);
    expect(JSON.stringify(env.server.runners.list())).not.toContain(FAKE_KEY);
    expect(JSON.stringify(session)).not.toContain(FAKE_KEY);
    // The sandbox user's home holds only the install-script settings, never the key.
    expect(filesHolding(join(box.home, FAKE_SANDBOX_USER_HOME), FAKE_KEY)).toEqual([]);
    // A refusal names the provider and the fix, never a value.
    await env.call("DELETE", "/sign-in/fake-keyed/options/api-key");
    const refused = await env.start(keyed).catch((error: Error) => error.message);
    expect(String(refused)).toContain("Fake (keyed) has no sign-in for sandboxes yet");
    expect(String(refused)).not.toContain(FAKE_KEY);
    expect(readFileSync(join(env.home, "harden-sandbox-sign-in.json"), "utf8")).not.toContain(
      FAKE_KEY,
    );
  });
});

describe("a new link", () => {
  it("after a wake sends the key again before the session resumes", async () => {
    await setFakeKey(env);
    await env.settings({ idleStopMinutes: 15 });
    const id = await env.started(keyed);
    const record = recordOf(env, id)?.id as string;
    await env.lifecycle.tick();
    env.advance(16 * MIN);
    await env.lifecycle.tick();
    expect(env.boxOf(id).state).toBe("stopped");
    const before = watch.sent.filter((s) => s.recordId === record).length;

    await env.send(id, "after the wake");
    await waitUntil(() => replies(env, id).some((t) => t.includes("after the wake")));
    expect(watch.sent.filter((s) => s.recordId === record)).toHaveLength(before + 1);
    expect(replies(env, id).at(-1)).toBe(`Echo: after the wake [key ${FAKE_KEY_PRINT}]`);
  });
});

describe("Docker", () => {
  it("follows the same rule in place of upstream's credential-free refusal", async () => {
    const project = env.server.services.projects.get(env.projectId);
    const docker = { ...project, execution: { ...project.execution, backend: "docker" as const } };
    const info = {
      id: "fake-keyed",
      displayName: "Fake (keyed)",
      capabilities: { credentialFree: false },
    } as never;
    expect(() => env.sandboxes.assertStartable("agent", docker, info)).toThrow(
      "Fake (keyed) has no sign-in for sandboxes yet",
    );
    await setFakeKey(env);
    expect(() => env.sandboxes.assertStartable("agent", docker, info)).not.toThrow();
  });
});

describe("install scripts", () => {
  const userHome = (id: string) => join(env.boxOf(id).home, FAKE_SANDBOX_USER_HOME);
  it("are off in an automation's sandbox and on in a person's, before setup runs", async () => {
    const person = await env.started({ startedBy: { kind: "user" } });
    expect(filesHolding(userHome(person), "ignore-scripts=true")).toEqual([]);
    const automation = await env.started({ startedBy: { kind: "automation", id: "nightly" } });
    const npmrc = readFileSync(join(userHome(automation), ".npmrc"), "utf8");
    expect(npmrc).toBe("ignore-scripts=true\n");
  });
});

describe("the sign-in test", () => {
  it("runs in a throwaway sandbox, reports the scripted check and removes the sandbox", async () => {
    const none = await env.call("POST", "/sign-in/fake-keyed/test", { backend: FAKE });
    expect(HardenSignInTest.parse(none.body)).toMatchObject({ ok: false, auth: "signed_out" });
    await setFakeKey(env);
    // Starting one is this computer only: it makes a sandbox (F7).
    const phone = await env.call("POST", "/sign-in/fake-keyed/test", { backend: FAKE }, PHONE);
    expect(phone.status).toBe(403);
    const res = await env.call("POST", "/sign-in/fake-keyed/test", { backend: FAKE });
    const test = HardenSignInTest.parse(res.body);
    expect(test).toMatchObject({ ok: true, auth: "signed_in", version: "1.0.0", backend: FAKE });
    expect(JSON.stringify(test)).not.toContain(FAKE_KEY);
    expect(fakeSandboxCloud.sandboxes.size).toBe(0);
    expect((await row("fake-keyed"))?.lastTest?.ok).toBe(true);
    expect(filesHolding(env.home, FAKE_KEY)).toEqual([]);
  });

  it("removes a sandbox its provider made though provisioning failed (F7)", async () => {
    await setFakeKey(env);
    fakeSandboxCloud.failAfterCreate = new Error("the provider's answer was lost");
    const res = await env.call("POST", "/sign-in/fake-keyed/test", { backend: FAKE });
    expect(HardenSignInTest.parse(res.body)).toMatchObject({ ok: false, auth: "unknown" });
    expect(fakeSandboxCloud.calls.some((c) => c.startsWith("create "))).toBe(true);
    expect(fakeSandboxCloud.sandboxes.size).toBe(0);
  });

  it("leaves one it couldn't remove to the sweep, which removes it with its disk (F7)", async () => {
    await setFakeKey(env);
    fakeSandboxCloud.failRemove = new Error("the provider can't remove it now");
    const res = await env.call("POST", "/sign-in/fake-keyed/test", { backend: FAKE });
    expect(HardenSignInTest.parse(res.body).ok).toBe(true);
    expect(fakeSandboxCloud.sandboxes.size).toBe(1);
    fakeSandboxCloud.failRemove = null;
    // Not within its first ten minutes (its record might be on the way), then removed.
    expect(await env.lifecycle.sweep()).toEqual([]);
    env.advance(11 * 60_000);
    const [name] = [...fakeSandboxCloud.sandboxes.keys()];
    expect(await env.lifecycle.sweep()).toEqual([name]);
    expect(fakeSandboxCloud.sandboxes.size).toBe(0);
    expect(fakeSandboxCloud.calls).toContain(`remove ${name}`);
  });

  it("runs one at a time and at most six in ten minutes (F7)", () => {
    const owner = {};
    const release = claimSignInTest(owner, 0);
    expect(() => claimSignInTest(owner, 1)).toThrow(/already running/);
    release();
    for (let i = 1; i < SIGN_IN_TESTS_PER_WINDOW; i++) claimSignInTest(owner, i * 1000)();
    expect(() => claimSignInTest(owner, 10_000)).toThrow(/At most 6 sign-in tests/);
    // The window slides: the first start ages out.
    claimSignInTest(owner, SIGN_IN_TEST_WINDOW_MS + 1)();
    // Each server has its own.
    claimSignInTest({}, 10_000)();
  });
});

describe("key delivery at the provider's proxy (C8)", () => {
  it("is switched on this computer only, and only where a backend can inject", async () => {
    const phone = await env.call("PUT", "/sign-in/codex/delivery", { mode: "proxy" }, PHONE);
    expect(phone.status).toBe(403);
    // The scripted backend can't inject: nothing to switch to, and the row says why.
    const here = await env.call("PUT", "/sign-in/codex/delivery", { mode: "proxy" });
    expect(here.status).toBe(400);
    expect((await row("codex"))?.delivery).toMatchObject({ mode: "link", proxy: "not_offered" });
    // Back over the link is accepted (it is already).
    expect((await env.call("PUT", "/sign-in/codex/delivery", { mode: "link" })).status).toBe(200);
  });
});
