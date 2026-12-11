import { describe, expect, it } from "vitest";
import {
  HARDEN_CREDENTIAL_MAX,
  HARDEN_PROVIDER_SECRET_KEYS,
  HARDEN_PROVIDER_SIGN_IN,
  HARDEN_SANDBOX_SECRET_KEYS,
  HardenPlacements,
  HardenRepoProtection,
  HardenSignInFile,
  HardenSignInTest,
  HardenSignInTested,
  HardenSignInView,
  hardenSignInSpec,
  hardenSignInTested,
  hardenSignInTestIsCurrent,
  isHardenSandboxSecretKey,
  RunnerCommand,
  RunnerCommandResults,
  RunnerToServerMessage,
  SecretKey,
} from "../src";

/**
 * Cloud sandboxes phase C6: provider sign-in for sandboxes, the runner commands that carry it,
 * the push rule's inspection and the default branch's protection. Every value is fake.
 */

const KEY = "fake-c6-contract-key-NOT-A-REAL-KEY";

describe("the sign-in table", () => {
  it("names one keychain entry per option, each a key upstream's routes refuse", () => {
    const keys = HARDEN_PROVIDER_SIGN_IN.flatMap((spec) => spec.options.map((o) => o.key));
    expect([...keys].sort()).toEqual([...HARDEN_PROVIDER_SECRET_KEYS].sort());
    for (const key of keys) {
      expect(HARDEN_SANDBOX_SECRET_KEYS).toContain(key);
      expect(isHardenSandboxSecretKey(key)).toBe(true);
      expect(SecretKey.parse(key)).toBe(key);
    }
  });

  it("puts Claude Code's subscription token first and gives Codex API keys only", () => {
    const claude = hardenSignInSpec("claude");
    expect(claude?.options.map((o) => o.id)).toEqual(["subscription-token", "api-key"]);
    expect(claude?.options[0]).toMatchObject({
      env: ["CLAUDE_CODE_OAUTH_TOKEN"],
      lifetimeDays: 365,
      makeCommand: "claude setup-token",
    });
    expect(hardenSignInSpec("codex")?.options.map((o) => o.id)).toEqual(["api-key"]);
    expect(hardenSignInSpec("fake")).toBeUndefined();
    // Checks are argument lists from the table, never a shell line.
    for (const spec of HARDEN_PROVIDER_SIGN_IN) {
      for (const argv of [spec.check.version, spec.check.auth]) {
        for (const arg of argv ?? []) expect(arg).not.toMatch(/[;&|`$<>]/);
      }
    }
  });
});

describe("sign-in shapes", () => {
  it("round-trip the file, the view and a test; none holds a value", () => {
    const file = {
      providers: {
        claude: {
          use: "api-key",
          storedAt: { "api-key": "2026-11-28T10:00:00.000Z" },
          delivery: "proxy" as const,
          swapSeenAt: { "api-key": "2026-11-29T10:00:00.000Z" },
        },
      },
    };
    expect(HardenSignInFile.parse(file)).toEqual(file);
    expect(HardenSignInFile.parse({ providers: { codex: {} } })).toEqual({
      providers: { codex: { use: "default", storedAt: {}, delivery: "link", swapSeenAt: {} } },
    });
    const test = {
      provider: "claude",
      backend: "fake-sandbox",
      tested: {
        option: "subscription-token",
        storedAt: "2026-11-28T10:00:00.000Z",
        endpoint: null,
      },
      ok: true,
      version: "2.1.0 (Claude Code)",
      auth: "signed_in" as const,
      detail: null,
      checkedAt: "2026-11-28T10:00:00.000Z",
    };
    expect(HardenSignInTest.parse(test)).toEqual(test);
    const view = {
      providers: [
        {
          provider: "claude",
          label: "Claude Code",
          options: [
            {
              id: "subscription-token",
              label: "Subscription token",
              env: ["CLAUDE_CODE_OAUTH_TOKEN"],
              help: "…",
              set: true,
              storedAt: "2026-11-28T10:00:00.000Z",
              expiresAt: "2027-11-28T10:00:00.000Z",
              expiringSoon: false,
              makeCommand: "claude setup-token",
            },
          ],
          use: "default",
          using: "subscription-token",
          reason: null,
          holders: [{ backend: "fake-sandbox", name: "box-1", sessionId: "s1" }],
          lastTest: test,
          delivery: {
            mode: "link" as const,
            proxy: "not_offered" as const,
            reason: "A subscription token always goes over the link",
            note: null,
            backends: ["Vercel Sandbox"],
            swapSeenAt: null,
          },
        },
      ],
      keychain: "keyring" as const,
      remote: false,
      testPlaces: [{ backend: "docker", label: "Docker" }],
    };
    expect(HardenSignInView.parse(view)).toEqual(view);
    // A test that had nothing to send records no option.
    expect(HardenSignInTest.parse({ ...test, tested: null }).tested).toBeNull();
  });
});

describe("whether a test's result is current", () => {
  const at = "2026-12-09T10:00:00.000Z";
  const settings = {
    baseUrl: "https://llm.example.com/v1",
    providerId: "acme",
    model: "model-a",
    models: [],
  };
  const endpointOption = { id: "custom-endpoint", storedAt: at, endpoint: { settings } };
  const keyOption = { id: "api-key", storedAt: at };

  it("records the option, its key's age and an endpoint's identity, never a key", () => {
    expect(hardenSignInTested(keyOption)).toEqual({
      option: "api-key",
      storedAt: at,
      endpoint: null,
    });
    const tested = hardenSignInTested(endpointOption);
    expect(tested).toEqual({
      option: "custom-endpoint",
      storedAt: at,
      endpoint: "acme https://llm.example.com/v1 model-a",
    });
    expect(HardenSignInTested.parse(tested)).toEqual(tested);
    expect(hardenSignInTested(null)).toBeNull();
    expect(hardenSignInTested({ ...endpointOption, endpoint: { settings: null } })).toBeNull();
  });

  it("is current only for the same option, key and endpoint", () => {
    const test = { tested: hardenSignInTested(keyOption) };
    expect(hardenSignInTestIsCurrent(test, hardenSignInTested(keyOption))).toBe(true);
    // A pass of the API key, then the endpoint in use: not its result.
    expect(hardenSignInTestIsCurrent(test, hardenSignInTested(endpointOption))).toBe(false);
    // The key set again since.
    const reset = { ...keyOption, storedAt: "2026-12-09T11:00:00.000Z" };
    expect(hardenSignInTestIsCurrent(test, hardenSignInTested(reset))).toBe(false);
    // The endpoint changed since its test.
    const endpointTest = { tested: hardenSignInTested(endpointOption) };
    for (const change of [
      { baseUrl: "https://other.example.com/v1" },
      { model: "model-b" },
      { providerId: "other" },
    ]) {
      const moved = { ...endpointOption, endpoint: { settings: { ...settings, ...change } } };
      expect(hardenSignInTestIsCurrent(endpointTest, hardenSignInTested(moved))).toBe(false);
    }
    expect(hardenSignInTestIsCurrent(endpointTest, hardenSignInTested(endpointOption))).toBe(true);
    // Nothing in use, or a test that recorded nothing.
    expect(hardenSignInTestIsCurrent(test, null)).toBe(false);
    expect(hardenSignInTestIsCurrent({ tested: null }, hardenSignInTested(keyOption))).toBe(false);
  });
});

describe("the runner commands", () => {
  it("are runner commands with results, and bound what they carry", () => {
    const credentials = {
      name: "harden.credentials" as const,
      providers: { claude: { CLAUDE_CODE_OAUTH_TOKEN: KEY } },
    };
    expect(RunnerCommand.parse(credentials)).toEqual(credentials);
    const tooLong = { claude: { ANTHROPIC_API_KEY: "x".repeat(HARDEN_CREDENTIAL_MAX + 1) } };
    expect(RunnerCommand.safeParse({ ...credentials, providers: tooLong }).success).toBe(false);
    const badName = { claude: { "lower case": KEY } };
    expect(RunnerCommand.safeParse({ ...credentials, providers: badName }).success).toBe(false);
    for (const command of [
      { name: "harden.installScripts" as const, allow: false },
      { name: "harden.signIn.check" as const, provider: "claude" },
      { name: "harden.git.inspect" as const, cwd: "/ws/s1" },
    ]) {
      expect(RunnerCommand.parse(command)).toEqual(command);
    }
    expect(RunnerCommandResults["harden.credentials"].parse({ providers: ["claude"] })).toEqual({
      providers: ["claude"],
    });
    const inspect = {
      config: [{ scope: "local", key: "remote.origin.url", value: "https://github.com/a/b.git" }],
      hooks: [],
      truncated: false,
    };
    expect(RunnerCommandResults["harden.git.inspect"].parse(inspect)).toEqual(inspect);
    // A runner that doesn't say whether its listing is whole isn't believed (review fixes 2).
    const { truncated: _t, ...unsaid } = inspect;
    expect(RunnerCommandResults["harden.git.inspect"].safeParse(unsaid).success).toBe(false);
  });

  it("push from a sandbox only as the server names it: URL, branch, nothing else (F1)", () => {
    const push = {
      name: "harden.git.push" as const,
      cwd: "/ws/s1",
      url: "https://github.com/acme/widgets.git",
      branch: "codeden/fix-login-a1b2",
      setUpstream: true,
      credential: { scope: "https://github.com", username: "x-access-token", password: KEY },
    };
    expect(RunnerCommand.parse(JSON.parse(JSON.stringify(push)))).toEqual(push);
    expect(
      RunnerCommandResults["harden.git.push"].parse({ remote: "origin", branch: push.branch }),
    ).toEqual({ remote: "origin", branch: push.branch });
    for (const branch of [
      "HEAD",
      "-f",
      "a..b",
      "x:main",
      "+x",
      "refs/heads/x",
      "a b",
      "x.lock",
      "",
    ]) {
      expect(RunnerCommand.safeParse({ ...push, branch }).success, branch).toBe(false);
    }
    for (const url of [
      "--receive-pack=x",
      "ssh://github.com/a/b",
      "git@github.com:a/b.git",
      "https://a b",
    ]) {
      expect(RunnerCommand.safeParse({ ...push, url }).success, url).toBe(false);
    }
    expect(RunnerCommand.safeParse({ ...push, url: "file:///tmp/origin.git" }).success).toBe(true);
  });

  it("can't be asked for by a runner: nothing it sends is a command or a request for one", () => {
    const asks = [
      { type: "command", id: "1", command: { name: "harden.credentials", providers: {} } },
      { type: "harden.credentials", providers: {} },
      { type: "credentials.request", provider: "claude" },
    ];
    for (const message of asks)
      expect(RunnerToServerMessage.safeParse(message).success).toBe(false);
  });
});

describe("the default branch's protection", () => {
  it("round-trips, and the picker's list carries it (absent from older servers)", () => {
    const protection = {
      projectId: "p1",
      repo: "acme/widgets",
      defaultBranch: "main",
      protected: false,
      signaturesRequired: null,
      checkedAt: "2026-11-28T10:00:00.000Z",
      error: null,
      otherRefs: { branches: false, tags: null },
    };
    expect(HardenRepoProtection.parse(protection)).toEqual(protection);
    const list = {
      projectId: "p1",
      placements: [],
      defaultBackend: "local",
      locked: null,
      notice: "…",
    };
    expect(HardenPlacements.parse(list)).toEqual(list);
    expect(HardenPlacements.parse({ ...list, protection }).protection).toEqual(protection);
  });
});
