import { describe, expect, it } from "vitest";
import {
  CloudBackendSettings,
  CloudBackendStatus,
  type CloudCapabilities,
  DeleteHardenSandbox,
  defaultCloudBackendSettings,
  defaultHardenSandboxesSettings,
  HARDEN_SANDBOX_EXTRA_HOSTS_MAX,
  HARDEN_SANDBOX_SECRET_KEYS,
  HardenDockerStatus,
  HardenLiveSandbox,
  HardenLiveSandboxes,
  HardenSandboxesSettings,
  HardenSandboxesSettingsView,
  HardenSandboxesStatus,
  isHardenSandboxSecretKey,
  isPlainHostname,
  SandboxExtraHosts,
  SandboxHostname,
  SecretKey,
  SetHardenSandboxCredential,
  SetHardenSandboxesSettings,
  StopHardenSandbox,
} from "../src";

/** Cloud sandboxes phase C2: the Sandboxes page's settings and API round-trip and validate. */

const capabilities: CloudCapabilities = {
  stdioLink: true,
  maxRunMs: null,
  extendRun: false,
  stopKeeps: "disk",
  snapshots: false,
  fork: false,
  usage: { activeCpu: "none", memory: "none", network: "none", cost: "none" },
  processLogs: false,
  publicPorts: { max: 0, providerAuth: false },
  networkPolicy: "allow-list",
  credentialInjection: false,
  regions: [{ id: "local", label: "This process" }],
  sizes: [{ id: "small", vcpus: 2, memoryMb: 4096, label: "2 vCPU, 4 GB" }],
  arch: "arm64",
};

const settings = {
  ...defaultCloudBackendSettings(true),
  region: "local",
  sizeId: "small",
  runCapMinutes: 45,
  extraHosts: ["registry.example.com"],
};

describe("the settings file", () => {
  it("round-trips, with a backend's settings, a project's overrides and a snapshot", () => {
    const file: HardenSandboxesSettings = {
      defaultBackend: "fake-sandbox",
      backends: { "fake-sandbox": settings },
      projects: { p1: { network: "open", installScripts: "off" } },
      snapshots: {
        "fake-sandbox": [
          {
            image: "snap_1",
            region: "local",
            version: "0.7.12",
            digest: "sha256:abc",
            createdAt: "2026-11-28T10:00:00.000Z",
            sizeBytes: 2_100_000_000,
          },
        ],
      },
    };
    expect(HardenSandboxesSettings.parse(JSON.parse(JSON.stringify(file)))).toEqual(file);
    expect(HardenSandboxesSettings.parse(defaultHardenSandboxesSettings())).toEqual({
      defaultBackend: "local",
      backends: {},
      projects: {},
      snapshots: {},
    });
  });

  it("starts a backend off and restricted, stopping after 5 minutes idle or waiting on you", () => {
    expect(defaultCloudBackendSettings()).toEqual({
      enabled: false,
      region: null,
      sizeId: null,
      runCapMinutes: null,
      concurrency: 4,
      idleStopMinutes: 5,
      waitingStopMinutes: 5,
      network: "restricted",
      extraHosts: [],
      monthlyCapUsd: 20,
      hourlyWarnUsd: 0.5,
      publicLinks: false,
      publicLinkMinutes: 60,
    });
  });

  it("refuses figures out of range and a backend id it doesn't know", () => {
    const bad = (over: object) => CloudBackendSettings.safeParse({ ...settings, ...over }).success;
    expect(bad({ concurrency: 0 })).toBe(false);
    expect(bad({ idleStopMinutes: 0 })).toBe(false);
    expect(bad({ runCapMinutes: 2 })).toBe(false);
    expect(bad({ network: "anything" })).toBe(false);
    expect(
      SetHardenSandboxesSettings.safeParse({
        defaultBackend: "local",
        backends: { "other-cloud": settings },
        projects: {},
      }).success,
    ).toBe(false);
  });

  it("can't carry snapshots in a request: those are the server's", () => {
    const parsed = SetHardenSandboxesSettings.parse({
      defaultBackend: "local",
      backends: {},
      projects: {},
      snapshots: { "fake-sandbox": [] },
    });
    expect(parsed).not.toHaveProperty("snapshots");
  });
});

describe("extra hosts", () => {
  it.each(["registry.example.com", "a.b", "my-mirror.internal.example", "x1.example.co.uk"])(
    "accepts the plain hostname %s",
    (host) => {
      expect(isPlainHostname(host)).toBe(true);
    },
  );

  it.each([
    "localhost",
    "*.example.com",
    "https://example.com",
    "example.com:8080",
    "example.com/path",
    "10.0.0.1",
    "-bad.example.com",
    "bad-.example.com",
    "exa mple.com",
    "example..com",
    ".example.com",
    `${"a".repeat(64)}.com`,
    "",
  ])("refuses %j, which isn't a plain hostname", (host) => {
    expect(isPlainHostname(host)).toBe(false);
    expect(SandboxHostname.safeParse(host).success).toBe(false);
  });

  it("takes off spaces and capitals, and names a refused entry in its message", () => {
    expect(SandboxHostname.parse("  Registry.Example.COM ")).toBe("registry.example.com");
    const refused = SandboxHostname.safeParse("*.example.com");
    expect(refused.success ? "" : refused.error.issues[0]?.message).toContain('"*.example.com"');
  });

  it("allows at most 64, each once", () => {
    const hosts = (n: number) => Array.from({ length: n }, (_, i) => `h${i}.example.com`);
    expect(SandboxExtraHosts.safeParse(hosts(HARDEN_SANDBOX_EXTRA_HOSTS_MAX)).success).toBe(true);
    expect(SandboxExtraHosts.safeParse(hosts(HARDEN_SANDBOX_EXTRA_HOSTS_MAX + 1)).success).toBe(
      false,
    );
    const twice = SandboxExtraHosts.safeParse(["a.example.com", "A.example.com"]);
    expect(twice.success ? "" : twice.error.issues[0]?.message).toBe(
      '"a.example.com" is listed twice',
    );
  });
});

describe("credentials", () => {
  it("are keychain keys of upstream's SecretKey, which the fork's check recognises", () => {
    for (const key of HARDEN_SANDBOX_SECRET_KEYS) {
      expect(SecretKey.options).toContain(key);
      expect(isHardenSandboxSecretKey(key)).toBe(true);
    }
    expect(isHardenSandboxSecretKey("github.token")).toBe(false);
  });

  it("take a value without the spaces around it, and never an empty one", () => {
    expect(SetHardenSandboxCredential.parse({ value: " tok \n" })).toEqual({ value: "tok" });
    expect(SetHardenSandboxCredential.safeParse({ value: "  " }).success).toBe(false);
  });
});

describe("the API's answers", () => {
  it("round-trip: the settings view, the status, the live list and the actions", () => {
    const view: HardenSandboxesSettingsView = {
      remote: true,
      keychain: "memory",
      defaultBackend: "local",
      defaultChoices: [
        { backend: "local", label: "This computer" },
        { backend: "fake-sandbox", label: "Scripted sandboxes" },
      ],
      backends: [
        {
          backend: "fake-sandbox",
          label: "Scripted sandboxes",
          description: null,
          capabilities,
          credentials: [
            {
              key: "harden.fake-sandbox.token",
              label: "Test token",
              help: null,
              required: false,
              set: true,
            },
          ],
          settings,
          snapshots: [],
        },
      ],
      projects: [
        { projectId: "p1", name: "widgets", settings: { network: null, installScripts: "on" } },
      ],
    };
    expect(HardenSandboxesSettingsView.parse(JSON.parse(JSON.stringify(view)))).toEqual(view);

    const status: HardenSandboxesStatus = {
      docker: HardenDockerStatus.parse({
        status: {
          backend: "docker",
          available: false,
          code: "daemon_down",
          version: null,
          reason: "Docker isn't running",
          fix: "Start Docker Desktop",
        },
        limits: { cpus: 2, memoryMb: 4096 },
        networkPolicy: "none",
      }),
      backends: [
        {
          backend: "fake-sandbox",
          state: "off",
          status: CloudBackendStatus.parse({
            backend: "fake-sandbox",
            available: false,
            code: "turned_off",
            version: null,
            reason: "Turned off",
            fix: null,
          }),
          testedAt: null,
        },
      ],
    };
    expect(HardenSandboxesStatus.parse(JSON.parse(JSON.stringify(status)))).toEqual(status);

    const sandbox: HardenLiveSandbox = {
      backend: "docker",
      backendLabel: "Docker",
      name: "codeden-abc",
      state: "unknown",
      sessionId: null,
      sessionTitle: null,
      projectId: null,
      projectName: null,
      busy: false,
      orphan: true,
      createdAt: null,
      runExpiresAt: null,
      costUsd: null,
      costSource: null,
      version: null,
      runStartedAt: null,
      wallMs: null,
      activeCpuMs: null,
      stoppedBecause: null,
      runnerLog: false,
      mustStop: null,
      suspect: false,
    };
    const list = { remote: false, sandboxes: [sandbox], problems: [], unreadableBooks: [] };
    expect(HardenLiveSandboxes.parse(JSON.parse(JSON.stringify(list)))).toEqual(list);
    // A sandbox that must stop, and a backend whose book couldn't be read (final review).
    const held = {
      ...list,
      sandboxes: [
        {
          ...sandbox,
          mustStop: {
            reason: "A rule couldn't be confirmed removed",
            since: "2026-11-29T10:00:00.000Z",
            attempts: 2,
          },
          suspect: true,
        },
      ],
      unreadableBooks: [{ backendLabel: "Vercel Sandbox", since: "2026-11-29T10:00:00.000Z" }],
    };
    expect(HardenLiveSandboxes.parse(JSON.parse(JSON.stringify(held)))).toEqual(held);
    // An answer from before reads with neither (absent: nothing must stop, nothing suspect).
    const { mustStop: _m, suspect: _s, ...older } = sandbox;
    expect(HardenLiveSandbox.parse(older)).toEqual(older);
    expect(HardenLiveSandbox.safeParse({ ...sandbox, backend: "local" }).success).toBe(false);

    expect(StopHardenSandbox.parse({ backend: "fake-sandbox" })).toEqual({
      backend: "fake-sandbox",
    });
    expect(DeleteHardenSandbox.parse({ backend: "docker" })).toEqual({
      backend: "docker",
      force: false,
    });
  });
});
