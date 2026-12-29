import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  HARDEN_OPENCODE_CONFIG_ENV,
  HARDEN_OPENCODE_ENDPOINT_KEY_ENV,
  HARDEN_SANDBOX_BASE_HOSTS,
  type HardenSignInTest,
  HardenSignInView,
} from "@codeden/contracts";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { sandboxNetwork } from "../src/harden/sandboxes/network";
import { HARDEN_SIGN_IN_FILE } from "../src/harden/sandboxes/sign-in/store";
import type { HardenSandboxService } from "../src/harden/sandboxes/wrapper";
import { createSandboxesEnv, PHONE, type SandboxesEnv } from "./support/harden-sandboxes-env";
import { filesHolding } from "./support/harden-sign-in-env";

/**
 * OpenCode's OpenAI-compatible endpoint in sandboxes (design §9.2, "OpenCode's own endpoint"):
 * its settings are saved on this computer only and checked; it is used only with both its
 * settings and its key; the runner is sent the key in one variable and a config that names that
 * variable; a restricted sandbox allows the endpoint's host. Every value is fake.
 */

const KEY = "fake-endpoint-key-7a6b5c4d3e2f-NOT-A-REAL-KEY";
const SETTINGS = {
  baseUrl: "https://llm.example.test/v1/",
  providerId: "acme",
  model: "coder-large",
  models: ["coder-small"],
};

let env: SandboxesEnv;
beforeEach(async () => {
  env = await createSandboxesEnv();
});
afterEach(async () => {
  await env.close();
});

const signIn = () => (env.server.services.sandboxes as HardenSandboxService).signIn;
const row = async () =>
  HardenSignInView.parse((await env.call("GET", "/sign-in")).body).providers.find(
    (p) => p.provider === "opencode",
  );
const saveSettings = (settings: unknown, peer?: string) =>
  env.call("PUT", "/sign-in/opencode/endpoint", { settings }, peer);
const saveKey = (value = KEY, peer?: string) =>
  env.call("PUT", "/sign-in/opencode/options/custom-endpoint", { value }, peer);

describe("OpenCode's own endpoint", () => {
  it("is saved on this computer only, and a URL a sandbox must not reach is refused without being echoed", async () => {
    expect((await saveSettings(SETTINGS, PHONE)).status).toBe(403);
    expect((await saveKey(KEY, PHONE)).status).toBe(403);
    for (const baseUrl of [
      "http://llm.example.test/v1",
      "https://user:secret-in-url@llm.example.test/v1",
      "https://169.254.169.254/latest",
      "https://10.0.0.5/v1",
      "https://llm.example.test:8443/v1",
      "https://localhost/v1",
    ]) {
      const res = await saveSettings({ ...SETTINGS, baseUrl });
      expect(res.status, baseUrl).toBe(400);
      expect(res.text).not.toContain("secret-in-url");
    }
    expect((await row())?.options.find((o) => o.id === "custom-endpoint")?.endpoint).toEqual({
      settings: null,
    });
  });

  it("is used only with both its settings and its key, and sends the key once, by name in the config", async () => {
    expect((await saveKey()).status).toBe(200);
    // A key alone isn't enough: OpenCode wouldn't know where to send it.
    expect((await row())?.using).toBeNull();
    expect(signIn().refusal("opencode")).toBe("OpenCode has no sign-in for sandboxes yet");

    const saved = await saveSettings(SETTINGS);
    expect(saved.status).toBe(200);
    const view = HardenSignInView.parse(saved.body).providers.find(
      (p) => p.provider === "opencode",
    );
    expect(view?.using).toBe("custom-endpoint");
    expect(view?.options.find((o) => o.id === "custom-endpoint")?.endpoint?.settings).toEqual({
      ...SETTINGS,
      baseUrl: "https://llm.example.test/v1",
    });

    const sent = await signIn().envFor("opencode");
    expect(Object.keys(sent ?? {}).sort()).toEqual(
      [HARDEN_OPENCODE_CONFIG_ENV, HARDEN_OPENCODE_ENDPOINT_KEY_ENV].sort(),
    );
    expect(sent?.[HARDEN_OPENCODE_ENDPOINT_KEY_ENV]).toBe(KEY);
    const config = sent?.[HARDEN_OPENCODE_CONFIG_ENV] ?? "";
    expect(config).not.toContain(KEY);
    expect(JSON.parse(config)).toMatchObject({
      model: "acme/coder-large",
      providers: { acme: { env: [HARDEN_OPENCODE_ENDPOINT_KEY_ENV] } },
    });

    // Neither the page, the sign-in file nor the log holds the key.
    expect(JSON.stringify(await row())).not.toContain(KEY);
    const file = readFileSync(join(env.home, HARDEN_SIGN_IN_FILE), "utf8");
    expect(file).toContain("llm.example.test");
    expect(file).not.toContain(KEY);
    expect(filesHolding(env.home, KEY)).toEqual([]);
    expect(env.logs.join("\n")).not.toContain(KEY);
  });

  it("puts the endpoint's host on a restricted sandbox's list in place of the built-in APIs", async () => {
    const restricted = (hosts: readonly string[]) =>
      sandboxNetwork({ network: "restricted", extraHosts: [] }, { network: null }, hosts);
    expect(signIn().apiHosts("opencode")).toEqual(["api.anthropic.com", "api.openai.com"]);

    await saveSettings(SETTINGS);
    await saveKey();
    expect(signIn().apiHosts("opencode")).toEqual(["llm.example.test"]);
    const policy = restricted(signIn().apiHosts("opencode"));
    expect(policy).toEqual({
      mode: "restricted",
      hosts: [...new Set([...HARDEN_SANDBOX_BASE_HOSTS, "llm.example.test"])].sort(),
    });

    // Another option chosen: back to the built-in APIs.
    await env.call("PUT", "/sign-in/opencode/options/openai-api-key", { value: KEY });
    await env.call("PUT", "/sign-in/opencode/use", { use: "openai-api-key" });
    expect(signIn().apiHosts("opencode")).toEqual(["api.anthropic.com", "api.openai.com"]);
  });

  it("shows a sign-in test's result only while it is about the option and endpoint in use", async () => {
    const pass = (tested: HardenSignInTest["tested"]): HardenSignInTest => ({
      provider: "opencode",
      backend: "docker",
      tested,
      ok: true,
      version: "1.19.6",
      auth: "signed_in",
      detail: null,
      checkedAt: "2026-12-09T10:00:00.000Z",
    });
    const lastTest = async (test: HardenSignInTest) => {
      const rows = await signIn().view(
        () => [],
        () => test,
        { fake: false },
      );
      return rows.find((p) => p.provider === "opencode")?.lastTest ?? null;
    };

    // The OpenAI key passes its test...
    await env.call("PUT", "/sign-in/opencode/options/openai-api-key", { value: KEY });
    const keyTest = pass(signIn().tested("opencode"));
    expect(keyTest.tested).toMatchObject({ option: "openai-api-key", endpoint: null });
    expect(await lastTest(keyTest)).toEqual(keyTest);

    // ...then the endpoint is chosen: that pass isn't the endpoint's.
    await saveSettings(SETTINGS);
    await saveKey();
    await env.call("PUT", "/sign-in/opencode/use", { use: "custom-endpoint" });
    expect(await lastTest(keyTest)).toBeNull();

    const endpointTest = pass(signIn().tested("opencode"));
    expect(endpointTest.tested?.endpoint).toBe("acme https://llm.example.test/v1 coder-large");
    expect(await lastTest(endpointTest)).toEqual(endpointTest);
    expect(JSON.stringify(endpointTest)).not.toContain(KEY);

    // The endpoint changed after its test (or while it ran): the result is no longer current.
    await saveSettings({ ...SETTINGS, model: "coder-small" });
    expect(await lastTest(endpointTest)).toBeNull();
    // Its key set again: an older test isn't about it either.
    const current = pass(signIn().tested("opencode"));
    expect(await lastTest(current)).toEqual(current);
    // The store records the millisecond: let the clock move past this one first.
    const before = Date.now();
    while (Date.now() === before) await Promise.resolve();
    await saveKey("fake-endpoint-key-second-NOT-A-REAL-KEY");
    expect(await lastTest(current)).toBeNull();
  });
});
