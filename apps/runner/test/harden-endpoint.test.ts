import {
  HARDEN_OPENCODE_CONFIG_ENV,
  HARDEN_OPENCODE_ENDPOINT_KEY_ENV,
  HardenEndpointSettings,
  hardenEndpointEnv,
} from "@codeden/contracts";
import { hardenCheckOpenCodeEndpoint } from "@codeden/providers";
import { describe, expect, it } from "vitest";
import type { RunnerCore } from "../src/commands";
import { checkSignIn } from "../src/harden/checks";
import {
  executeHardenSandbox,
  hardenSessionOptions,
  registerHardenSandbox,
} from "../src/harden/sandbox";

/**
 * OpenCode at its own OpenAI-compatible endpoint in a sandbox's runner: the session gets the key
 * and the config in its own environment with its model resolved to one of the endpoint's, and the
 * sign-in test asks OpenCode whether it resolves the endpoint (scripted here: no OpenCode, no
 * network, no model). Every value is fake.
 */

const KEY = "fake-endpoint-key-9f8e7d6c5b4a-NOT-A-REAL-KEY";
const SETTINGS = HardenEndpointSettings.parse({
  baseUrl: "https://llm.example.test/v1",
  providerId: "acme",
  model: "coder-large",
  models: ["coder-small"],
});
const HELD = hardenEndpointEnv(SETTINGS, KEY);

function sandboxCore(): RunnerCore {
  const core = { host: {}, home: "/nowhere", backend: "fake-sandbox" } as unknown as RunnerCore;
  registerHardenSandbox(core, {});
  return core;
}

describe("an OpenCode session at its own endpoint", () => {
  it("gets the key and the config in its own environment, with its model resolved to the endpoint's", async () => {
    const core = sandboxCore();
    await executeHardenSandbox(core, { name: "harden.credentials", providers: { opencode: HELD } });
    const open = (model?: string) =>
      hardenSessionOptions(core.host, "opencode", { cwd: "/ws", model } as never);
    expect(open("anthropic/claude-x").model).toBe("acme/coder-large");
    expect(open(undefined).model).toBe("acme/coder-large");
    expect(open("acme/coder-small").model).toBe("acme/coder-small");
    const env = open("acme/coder-small").env ?? {};
    expect(env[HARDEN_OPENCODE_ENDPOINT_KEY_ENV]).toBe(KEY);
    expect(env[HARDEN_OPENCODE_CONFIG_ENV]).not.toContain(KEY);
    // Another provider's session sees none of it, and keeps its model.
    const other = hardenSessionOptions(core.host, "codex", { cwd: "/ws", model: "gpt-x" } as never);
    expect(other.model).toBe("gpt-x");
    expect(other.env?.[HARDEN_OPENCODE_ENDPOINT_KEY_ENV]).toBeUndefined();
  });

  it("keeps its model when OpenCode signs in with a plain API key", async () => {
    const core = sandboxCore();
    await executeHardenSandbox(core, {
      name: "harden.credentials",
      providers: { opencode: { OPENAI_API_KEY: KEY } },
    });
    const opts = hardenSessionOptions(core.host, "opencode", {
      cwd: "/ws",
      model: "openai/gpt-x",
    } as never);
    expect(opts.model).toBe("openai/gpt-x");
  });
});

describe("the sign-in test at the endpoint", () => {
  const version = async () => ({ code: 0, output: "1.19.6\n", missing: false });

  it("asks OpenCode to resolve the endpoint instead of its own login list, and never calls a model", async () => {
    const ran: string[][] = [];
    const run = async (argv: readonly string[]) => {
      ran.push([...argv]);
      return version();
    };
    let given: Record<string, string> | undefined;
    const result = await checkSignIn({ name: "harden.signIn.check", provider: "opencode" }, HELD, {
      run,
      checkEndpoint: (env, endpoint, opts) => {
        given = env;
        return hardenCheckOpenCodeEndpoint(env, endpoint, {
          ...opts,
          read: async () => ({
            providers: [{ id: "acme" }],
            models: [{ providerID: "acme", id: "coder-large" }] as never,
            defaultModel: null,
          }),
        });
      },
    });
    expect(ran).toEqual([["opencode", "--version"]]);
    expect(given).toEqual(HELD);
    expect(result).toEqual({
      version: "1.19.6",
      auth: "signed_in",
      detail: "OpenCode resolves acme/coder-large from the endpoint's config (no model was called)",
    });
  });

  it("says what OpenCode didn't take, and never prints the key", async () => {
    const check = (catalog: { providers: { id: string }[]; models: unknown[] } | Error) =>
      checkSignIn({ name: "harden.signIn.check", provider: "opencode" }, HELD, {
        run: version,
        checkEndpoint: (env, endpoint) =>
          hardenCheckOpenCodeEndpoint(env, endpoint, {
            read: async () => {
              if (catalog instanceof Error) throw catalog;
              return { ...catalog, models: catalog.models as never, defaultModel: null };
            },
          }),
      });
    expect(await check({ providers: [], models: [] })).toMatchObject({
      auth: "signed_out",
      detail: `OpenCode doesn't list the provider "acme": its config wasn't taken`,
    });
    expect(await check({ providers: [{ id: "acme" }], models: [] })).toMatchObject({
      auth: "signed_out",
      detail: `OpenCode lists the provider "acme" but not the model acme/coder-large`,
    });
    const failed = await check(new Error(`start failed with ${KEY}`));
    expect(failed.auth).toBe("signed_out");
    expect(failed.detail).not.toContain(KEY);
  });

  it("reports OpenCode missing from the sandbox before asking anything else", async () => {
    let asked = false;
    const result = await checkSignIn({ name: "harden.signIn.check", provider: "opencode" }, HELD, {
      run: async () => ({ code: null, output: "", missing: true }),
      checkEndpoint: async () => {
        asked = true;
        return { resolved: true, detail: "" };
      },
    });
    expect(asked).toBe(false);
    expect(result).toEqual({
      version: null,
      auth: "unknown",
      detail: "opencode isn't installed in this sandbox",
    });
  });
});
