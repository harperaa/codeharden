import { describe, expect, it } from "vitest";
import {
  defaultSettings,
  HARDEN_CREDENTIAL_MAX,
  HARDEN_OPENCODE_COMPATIBLE_PACKAGE,
  HARDEN_OPENCODE_CONFIG_ENV,
  HARDEN_OPENCODE_ENDPOINT_KEY_ENV,
  HARDEN_PROVIDER_SECRET_KEYS,
  HardenEndpointSettings,
  HardenSignInFile,
  HardenSignInOptionView,
  hardenEndpointConfig,
  hardenEndpointEnv,
  hardenEndpointHost,
  hardenEndpointModel,
  hardenEndpointSuggestion,
  hardenEndpointUrlProblem,
  hardenHeldEndpoint,
  hardenProxyKey,
  hardenSignInSpec,
  isPlainHostname,
  RunnerCommand,
  SetHardenEndpoint,
} from "../src";

/**
 * OpenCode's OpenAI-compatible endpoint in sandboxes: the base URL's rules, the settings' round
 * trip, the config and variables a sandbox's runner is sent (the key only in its own variable),
 * the model a session resolves to there, and what the page may offer from the app's settings.
 * Every value is fake.
 */

const KEY = "fake-endpoint-key-0a1b2c3d4e5f-NOT-A-REAL-KEY";
const SETTINGS = HardenEndpointSettings.parse({
  baseUrl: "https://llm.example.test/v1/",
  providerId: "acme",
  model: "coder-large",
  models: ["coder-small", "coder-large", "org/coder-tiny"],
});

describe("the endpoint's base URL", () => {
  it("accepts https to a public hostname on the default port, stored without a trailing slash", () => {
    for (const url of [
      "https://llm.example.test",
      "https://llm.example.test/v1",
      "https://LLM.Example.Test:443/v1/",
      "  https://api.example.com/openai/v1  ",
    ]) {
      expect(hardenEndpointUrlProblem(url), url).toBeNull();
    }
    expect(SETTINGS.baseUrl).toBe("https://llm.example.test/v1");
    expect(
      HardenEndpointSettings.parse({ ...SETTINGS, baseUrl: "https://LLM.Example.Test:443/v1/" })
        .baseUrl,
    ).toBe("https://llm.example.test/v1");
    expect(hardenEndpointHost(SETTINGS)).toBe("llm.example.test");
    expect(isPlainHostname(hardenEndpointHost(SETTINGS))).toBe(true);
  });

  it("refuses what a sandbox mustn't be pointed at, without echoing the URL", () => {
    const refused: [string, RegExp][] = [
      ["llm.example.test/v1", /isn't a URL/],
      ["http://llm.example.test/v1", /https/],
      ["ftp://llm.example.test", /https/],
      ["https://user:pa55word@llm.example.test/v1", /user name or password/],
      ["https://token@llm.example.test/v1", /user name or password/],
      ["https://llm.example.test:8443/v1", /default port/],
      ["https://llm.example.test/v1?key=abc", /query/],
      ["https://llm.example.test/v1#x", /fragment/],
      ["https://127.0.0.1/v1", /private, loopback or link-local/],
      ["https://10.1.2.3/v1", /private, loopback or link-local/],
      ["https://172.20.0.1/v1", /private, loopback or link-local/],
      ["https://192.168.1.10/v1", /private, loopback or link-local/],
      ["https://169.254.169.254/latest", /private, loopback or link-local/],
      ["https://100.64.0.1/v1", /private, loopback or link-local/],
      ["https://0x7f.1/v1", /private, loopback or link-local/],
      ["https://2130706433/v1", /private, loopback or link-local/],
      ["https://[::1]/v1", /private, loopback or link-local/],
      ["https://[fe80::1]/v1", /private, loopback or link-local/],
      ["https://[fd00::1]/v1", /private, loopback or link-local/],
      ["https://[::ffff:127.0.0.1]/v1", /private, loopback or link-local/],
      ["https://8.8.8.8/v1", /not an IP address/],
      ["https://[2001:4860:4860::8888]/v1", /not an IP address/],
      ["https://localhost/v1", /this computer or the local network/],
      ["https://api.localhost/v1", /this computer or the local network/],
      ["https://printer.local/v1", /this computer or the local network/],
      ["https://llm.internal/v1", /this computer or the local network/],
      ["https://intranet/v1", /full hostname/],
      ["https://llm.example.test./v1", /full hostname/],
    ];
    for (const [url, why] of refused) {
      const problem = hardenEndpointUrlProblem(url);
      expect(problem, url).toMatch(why);
      expect(problem).not.toContain("pa55word");
      expect(HardenEndpointSettings.safeParse({ ...SETTINGS, baseUrl: url }).success, url).toBe(
        false,
      );
    }
    const error = HardenEndpointSettings.safeParse({
      ...SETTINGS,
      baseUrl: "https://user:pa55word@llm.example.test",
    }).error;
    expect(JSON.stringify(error?.issues.map((i) => i.message))).not.toContain("pa55word");
  });

  it("bounds the provider id and the models", () => {
    for (const providerId of ["", "a/b", "-x", "a b", "x".repeat(65)]) {
      expect(
        HardenEndpointSettings.safeParse({ ...SETTINGS, providerId }).success,
        providerId,
      ).toBe(false);
    }
    for (const model of ["", " ", "a b", "$(x)", "x".repeat(129)]) {
      expect(HardenEndpointSettings.safeParse({ ...SETTINGS, model }).success, model).toBe(false);
    }
    const tooMany = Array.from({ length: 33 }, (_, i) => `m${i}`);
    expect(HardenEndpointSettings.safeParse({ ...SETTINGS, models: tooMany }).success).toBe(false);
  });
});

describe("the endpoint's shapes", () => {
  it("round-trip in the sign-in file, the option's view and the save request; none holds a key", () => {
    const file = {
      providers: {
        opencode: {
          use: "custom-endpoint",
          storedAt: { "custom-endpoint": "2026-12-09T10:00:00.000Z" },
          delivery: "link" as const,
          swapSeenAt: {},
          endpoint: SETTINGS,
        },
      },
    };
    expect(HardenSignInFile.parse(JSON.parse(JSON.stringify(file)))).toEqual(file);
    // A file from before has no endpoint.
    expect(
      HardenSignInFile.parse({ providers: { opencode: {} } }).providers.opencode?.endpoint,
    ).toBe(undefined);
    const view = {
      id: "custom-endpoint",
      label: "OpenAI-compatible endpoint",
      env: [HARDEN_OPENCODE_ENDPOINT_KEY_ENV],
      help: "…",
      set: true,
      storedAt: "2026-12-09T10:00:00.000Z",
      expiresAt: null,
      expiringSoon: false,
      makeCommand: null,
      endpoint: { settings: SETTINGS },
    };
    expect(HardenSignInOptionView.parse(JSON.parse(JSON.stringify(view)))).toEqual(view);
    expect(
      HardenSignInOptionView.parse({ ...view, endpoint: { settings: null } }).endpoint,
    ).toEqual({
      settings: null,
    });
    expect(SetHardenEndpoint.parse({ settings: SETTINGS })).toEqual({ settings: SETTINGS });
  });

  it("is OpenCode's third option, a keychain entry of its own, and goes over the link only", () => {
    const opencode = hardenSignInSpec("opencode");
    expect(opencode?.options.map((o) => o.id)).toEqual([
      "anthropic-api-key",
      "openai-api-key",
      "custom-endpoint",
    ]);
    const option = opencode?.options[2];
    expect(option).toMatchObject({
      key: "harden.opencode.custom-api-key",
      env: [HARDEN_OPENCODE_ENDPOINT_KEY_ENV],
      endpoint: true,
    });
    expect(HARDEN_PROVIDER_SECRET_KEYS).toContain("harden.opencode.custom-api-key");
    // A custom host can't be given a proxy rule the live check confirmed: it goes over the link.
    expect(hardenProxyKey("opencode", "custom-endpoint")).toBeUndefined();
  });
});

describe("what a sandbox's runner is sent", () => {
  it("names the key's variable in the config, never the key", () => {
    const config = hardenEndpointConfig(SETTINGS);
    expect(config).toEqual({
      model: "acme/coder-large",
      providers: {
        acme: {
          name: "acme",
          env: [HARDEN_OPENCODE_ENDPOINT_KEY_ENV],
          package: HARDEN_OPENCODE_COMPATIBLE_PACKAGE,
          settings: { baseURL: "https://llm.example.test/v1" },
          models: {
            "coder-large": { name: "coder-large" },
            "coder-small": { name: "coder-small" },
            "org/coder-tiny": { name: "org/coder-tiny" },
          },
        },
      },
    });
    const env = hardenEndpointEnv(SETTINGS, KEY);
    expect(env[HARDEN_OPENCODE_ENDPOINT_KEY_ENV]).toBe(KEY);
    expect(env[HARDEN_OPENCODE_CONFIG_ENV]).not.toContain(KEY);
    expect(JSON.parse(env[HARDEN_OPENCODE_CONFIG_ENV] ?? "")).toEqual(config);
    // It fits the runner command that carries it.
    const command = { name: "harden.credentials" as const, providers: { opencode: env } };
    expect(RunnerCommand.parse(command)).toEqual(command);
    const most = HardenEndpointSettings.parse({
      ...SETTINGS,
      model: "m".repeat(128),
      models: Array.from({ length: 32 }, (_, i) => `${i}`.padEnd(128, "x")),
    });
    expect(JSON.stringify(hardenEndpointConfig(most)).length).toBeLessThan(HARDEN_CREDENTIAL_MAX);
  });

  it("is read back by the runner, and a session's model resolves to one of the endpoint's", () => {
    const held = hardenHeldEndpoint(hardenEndpointEnv(SETTINGS, KEY));
    expect(held).toEqual({
      providerId: "acme",
      model: "coder-large",
      models: ["coder-large", "coder-small", "org/coder-tiny"],
    });
    if (!held) throw new Error("not read");
    expect(hardenEndpointModel("acme/coder-small", held)).toBe("acme/coder-small");
    expect(hardenEndpointModel("acme/org/coder-tiny", held)).toBe("acme/org/coder-tiny");
    for (const model of [undefined, null, "", "default", "anthropic/claude-x", "acme/unlisted"]) {
      expect(hardenEndpointModel(model, held), String(model)).toBe("acme/coder-large");
    }
    // Another option's variables, a missing key or a config not of the server's making: no endpoint.
    expect(hardenHeldEndpoint({ OPENAI_API_KEY: KEY })).toBeNull();
    expect(hardenHeldEndpoint(undefined)).toBeNull();
    const env = hardenEndpointEnv(SETTINGS, KEY);
    expect(hardenHeldEndpoint({ ...env, [HARDEN_OPENCODE_ENDPOINT_KEY_ENV]: "" })).toBeNull();
    expect(hardenHeldEndpoint({ ...env, [HARDEN_OPENCODE_CONFIG_ENV]: "{" })).toBeNull();
    expect(
      hardenHeldEndpoint({
        ...env,
        [HARDEN_OPENCODE_CONFIG_ENV]: JSON.stringify({ model: "a/b", providers: { a: {}, b: {} } }),
      }),
    ).toBeNull();
  });
});

describe("what the page offers from the app's settings", () => {
  it("names the provider ids and models of OpenCode the settings name, never a built-in one", () => {
    const settings = defaultSettings();
    expect(hardenEndpointSuggestion(settings)).toEqual({ providerIds: [], models: {} });
    settings.providers.agent = { provider: "opencode", model: "acme/coder-large", effort: null };
    settings.providers.pm = { provider: "claude", model: "acme/ignored", effort: null };
    settings.models.custom = {
      opencode: [{ id: "acme/coder-small" }, { id: "anthropic/claude-x" }, { id: "no-slash" }],
    };
    settings.models.favorites = [
      { provider: "opencode", model: "acme/coder-large" },
      { provider: "opencode", model: "other/model-1" },
    ];
    expect(hardenEndpointSuggestion(settings)).toEqual({
      providerIds: ["acme", "other"],
      models: { acme: ["coder-large", "coder-small"], other: ["model-1"] },
    });
  });

  it("reads no inherited property for a provider id named like one (constructor, __proto__)", () => {
    const settings = defaultSettings();
    settings.models.custom = {
      opencode: [
        { id: "constructor/foo" },
        { id: "toString/bar" },
        { id: "constructor/baz" },
        { id: "__proto__/x" },
      ],
    };
    const suggestion = hardenEndpointSuggestion(settings);
    // `__proto__` isn't a provider id (it starts with an underscore), so it is left out.
    expect(suggestion.providerIds).toEqual(["constructor", "toString"]);
    expect(suggestion.models.constructor).toEqual(["foo", "baz"]);
    expect(suggestion.models.toString).toEqual(["bar"]);
    expect(suggestion.models.hasOwnProperty).toBeUndefined();
    expect(Object.getPrototypeOf(suggestion.models)).toBeNull();
  });
});
