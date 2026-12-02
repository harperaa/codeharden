import {
  type CloudBackendId,
  type CloudBackendStatus,
  type CloudCapabilities,
  defaultCloudBackendSettings,
  type HardenLiveSandbox,
  type HardenPrepareStatus,
  type HardenSandboxBackendInfo,
  type HardenSandboxBackendStatus,
  type HardenSandboxesSettingsView,
  type HardenSandboxesStatus,
  type HardenSecurityHold,
  type UnpushedWork,
} from "@codeden/contracts";
import type { HardenSandboxesApi } from "../harden-sandboxes-api";
import {
  MOCK_MONTH_USD,
  mockComputeReport,
  mockSandboxStats,
  mockSpend,
  withSpendingCap,
} from "./harden-compute";
import { mockHandoffApi } from "./harden-handoff";
import { addMockSandboxNotes } from "./harden-notes";
import {
  MOCK_PLACE_DOCKER,
  MOCK_PLACE_HERE,
  mockCloudPlaceFrom,
  mockLockedPlacements,
  mockPlacements,
  mockSessionHere,
  mockSessionPlace,
} from "./harden-placements";
import { mockApplied, mockRunnerLog } from "./harden-proxy";
import { mockPublicLinksApi } from "./harden-public-links";
import { mockSignInApi, mockSignInRefusal, mockSignInState } from "./harden-sign-in";
import { MOCK_VERCEL, MockVercel } from "./harden-vercel";

/**
 * The Sandboxes page in the mock client (`VITE_CODEDEN_MOCK=1` and the page's tests): one
 * scripted cloud backend that wants a test token, Docker running, and two sandboxes. A token
 * holding "wrong" is refused (signed out) and one holding "unreachable" fails the check, so
 * every state the page shows can be reached by hand.
 */

export const MOCK_SANDBOX_BACKEND = "fake-sandbox" as const;

export const MOCK_SANDBOX_CAPABILITIES: CloudCapabilities = {
  stdioLink: true,
  maxRunMs: 24 * 60 * 60_000,
  extendRun: true,
  stopKeeps: "disk",
  snapshots: true,
  fork: false,
  usage: { activeCpu: "after-run", memory: "after-run", network: "after-run", cost: "none" },
  processLogs: true,
  publicPorts: { max: 2, providerAuth: false },
  networkPolicy: "allow-list",
  credentialInjection: false,
  regions: [
    { id: "iad1", label: "Washington, D.C." },
    { id: "fra1", label: "Frankfurt" },
  ],
  sizes: [
    { id: "small", vcpus: 2, memoryMb: 4096, label: "2 vCPU, 4 GB" },
    { id: "large", vcpus: 8, memoryMb: 16384, label: "8 vCPU, 16 GB" },
  ],
  arch: "x64",
};

/** The scripted backend as the page shows it, before anything was set. */
export function mockSandboxBackendInfo(
  over: Partial<HardenSandboxBackendInfo> = {},
): HardenSandboxBackendInfo {
  return {
    backend: MOCK_SANDBOX_BACKEND,
    label: "Scripted sandboxes",
    description: "Development only: each sandbox is a runner in the app's own process.",
    capabilities: MOCK_SANDBOX_CAPABILITIES,
    credentials: [
      {
        key: "harden.fake-sandbox.token",
        label: "Test token",
        help: "Any value works; one with “wrong” in it is refused.",
        required: true,
        set: false,
      },
    ],
    settings: defaultCloudBackendSettings(true),
    snapshots: [],
    ...over,
  };
}

const MINUTE = 60_000;
const ago = (minutes: number) => new Date(Date.now() - minutes * MINUTE).toISOString();

/** One listed sandbox (defaults: a running one with its session). */
export function mockLiveSandbox(over: Partial<HardenLiveSandbox> = {}): HardenLiveSandbox {
  return {
    backend: MOCK_SANDBOX_BACKEND,
    backendLabel: "Scripted sandboxes",
    name: "ch-a1b2c3d4-9f0e1d",
    state: "running",
    sessionId: "s-login",
    sessionTitle: "Fix login redirect",
    projectId: "p-storefront",
    projectName: "storefront",
    busy: false,
    orphan: false,
    createdAt: ago(125),
    runExpiresAt: new Date(Date.now() + 21 * 60 * MINUTE).toISOString(),
    costUsd: 0.31,
    costSource: "estimated",
    version: "0.7.12",
    runStartedAt: ago(125),
    wallMs: 125 * MINUTE,
    activeCpuMs: 18 * MINUTE,
    stoppedBecause: null,
    runnerLog: over.backend === MOCK_VERCEL,
    ...over,
  };
}

const UNPUSHED: UnpushedWork = {
  current: "codeden/csv-export",
  uncommitted: 2,
  branches: [],
  stashes: 0,
};

export function mockHardenSandboxesApi(
  world?: Parameters<typeof addMockSandboxNotes>[0],
): HardenSandboxesApi {
  if (world) addMockSandboxNotes(world);
  let info = mockSandboxBackendInfo();
  let defaultBackend: HardenSandboxesSettingsView["defaultBackend"] = "local";
  let projects: HardenSandboxesSettingsView["projects"] = [
    {
      projectId: "p-storefront",
      name: "storefront",
      settings: { network: null, installScripts: null },
    },
  ];
  let token: string | null = null;
  let lastTest: { status: CloudBackendStatus; at: string } | null = null;
  const unpushed = new Map<string, UnpushedWork>([["ch-7e6d5c4b-0a1b2c", UNPUSHED]]);
  let live: HardenLiveSandbox[] = [
    mockLiveSandbox({ busy: true }),
    mockLiveSandbox({
      name: "ch-7e6d5c4b-0a1b2c",
      state: "stopped",
      sessionId: "s-csv",
      sessionTitle: "Add CSV export",
      orphan: true,
      createdAt: ago(26 * 60),
      runExpiresAt: null,
      costUsd: 0.12,
      runStartedAt: null,
      wallMs: 24 * MINUTE,
      activeCpuMs: 3 * MINUTE,
      stoppedBecause: "Stopped while idle; the next message wakes it",
    }),
    mockLiveSandbox({
      backend: MOCK_VERCEL,
      backendLabel: "Vercel Sandbox",
      name: "ch-5b1e2a90-c3d4e5",
      sessionId: "s-readme",
      sessionTitle: "Tidy the README",
      createdAt: ago(14),
      runStartedAt: ago(3),
      runExpiresAt: new Date(Date.now() + 57 * MINUTE).toISOString(),
      costUsd: 0.04,
      wallMs: 14 * MINUTE,
      activeCpuMs: 95_000,
    }),
    // A sandbox whose credential rule couldn't be confirmed removed, its stop not confirmed yet.
    mockLiveSandbox({
      name: "ch-3c9d7e11-f6a7b8",
      sessionId: "s-login",
      sessionTitle: "Fix the login redirect",
      createdAt: ago(41),
      runStartedAt: ago(41),
      runExpiresAt: new Date(Date.now() + 19 * MINUTE).toISOString(),
      costUsd: 0.09,
      wallMs: 41 * MINUTE,
      activeCpuMs: 4 * MINUTE,
      mustStop: {
        reason:
          "A credential rule at Scripted sandboxes' proxy couldn't be confirmed removed from ch-3c9d7e11-f6a7b8 (its API answered 503): the sandbox is stopped so no rule can outlive its run",
        since: ago(3),
        attempts: 3,
      },
    }),
  ];
  const vercel = new MockVercel();

  const view = (): HardenSandboxesSettingsView => ({
    remote: false,
    keychain: "keyring",
    defaultBackend,
    defaultChoices: [
      { backend: "local", label: "This computer" },
      { backend: "docker", label: "Docker" },
      { backend: MOCK_SANDBOX_BACKEND, label: info.label },
      { backend: MOCK_VERCEL, label: "Vercel Sandbox" },
    ],
    backends: [
      { ...info, credentials: info.credentials.map((c) => ({ ...c, set: token !== null })) },
      vercel.info(),
    ],
    projects,
  });

  const check = (): CloudBackendStatus => {
    const base = { backend: MOCK_SANDBOX_BACKEND, version: "mock", fix: null };
    if (token?.includes("wrong")) {
      return {
        ...base,
        available: false,
        code: "signed_out",
        reason: "The test token was refused",
        fix: "Replace the test token",
      };
    }
    if (token?.includes("unreachable")) {
      return {
        ...base,
        available: false,
        code: "detect_failed",
        reason: "The scripted provider can't be reached",
      };
    }
    return { ...base, available: true, code: "ok", reason: null };
  };

  const backendStatus = (test: boolean): HardenSandboxBackendStatus => {
    const off = !info.settings.enabled;
    if (off || token === null) {
      const status: CloudBackendStatus = {
        backend: MOCK_SANDBOX_BACKEND,
        available: false,
        code: off ? "turned_off" : "not_configured",
        version: null,
        reason: off
          ? `${info.label} is turned off`
          : `${info.label} isn't set up: Test token isn't set`,
        fix: off ? "Turn it on in Settings › Sandboxes" : "Set it in Settings › Sandboxes",
      };
      return {
        backend: MOCK_SANDBOX_BACKEND,
        state: off ? "off" : "not_set_up",
        status,
        testedAt: null,
        spend: mockSpend(info.settings.monthlyCapUsd),
        running: live.filter((s) => s.state === "running").length,
      };
    }
    if (test || !lastTest) lastTest = { status: check(), at: new Date().toISOString() };
    const { status, at } = lastTest;
    const state = status.available
      ? "available"
      : status.code === "signed_out"
        ? "signed_out"
        : "failed";
    return {
      backend: MOCK_SANDBOX_BACKEND,
      state,
      status,
      testedAt: at,
      spend: mockSpend(info.settings.monthlyCapUsd),
      running: live.filter((s) => s.state === "running").length,
    };
  };

  const list = () => ({ remote: false, sandboxes: live, problems: [] });
  // One example: the must-stop sandbox's session, held after a push moved another branch.
  let holds: HardenSecurityHold[] = [
    {
      sessionId: "s-login",
      projectId: null,
      repo: "acme/widgets",
      reason: "refs_changed",
      check: "after",
      changes: [
        {
          ref: "refs/heads/main",
          before: "a1b2c3d4e5f6".padEnd(40, "0"),
          after: "f6e5d4c3b2a1".padEnd(40, "0"),
        },
        { ref: "refs/notes/commits", before: null, after: "0badc0ffee00".padEnd(40, "0") },
      ],
      moreChanges: 0,
      detail: null,
      stopped: ["its running turn was interrupted"],
      raisedAt: new Date(Date.now() - 12 * 60_000).toISOString(),
    },
  ];

  /** Every place, the scripted backend's as its state on the mock page leaves it. */
  const places = () => [
    MOCK_PLACE_HERE,
    MOCK_PLACE_DOCKER,
    withSpendingCap(
      mockCloudPlaceFrom(info, backendStatus(false)),
      mockSpend(info.settings.monthlyCapUsd),
    ),
  ];
  const nextFor = (projectId: string, provider?: string) => {
    // A provider with no sign-in stored for sandboxes can't start in one (C6), as on the server.
    const refusal = mockSignInRefusal(signInState, provider);
    const placements = places().map((p) =>
      refusal && p.available && p.where !== "this-computer"
        ? {
            ...p,
            available: false,
            code: "needs_credentials" as const,
            reason: refusal,
            fix: "Add one under Settings › Sandboxes › Provider sign-in",
            fixPage: "sandboxes" as const,
          }
        : p,
    );
    const fallback = placements.some((p) => p.backend === defaultBackend)
      ? defaultBackend
      : "local";
    return mockPlacements(placements, {
      projectId,
      defaultBackend: fallback,
      protection: signInState.protection.get(projectId) ?? null,
    });
  };
  const signInState = mockSignInState();

  return {
    ...mockSignInApi(signInState),
    ...mockPublicLinksApi((sessionId) => sessionId === MOCK_SANDBOXED_SESSION),
    ...mockHandoffApi((sessionId) => sessionId === MOCK_SANDBOXED_SESSION),
    settings: async () => view(),
    saveSettings: async (next) => {
      defaultBackend = next.defaultBackend;
      const applied = mockApplied(vercel.info().settings, next.backends[MOCK_VERCEL], live);
      vercel.save(next.backends[MOCK_VERCEL]);
      const settings = next.backends[MOCK_SANDBOX_BACKEND];
      if (settings) {
        if (settings.enabled !== info.settings.enabled) lastTest = null;
        info = { ...info, settings };
      }
      projects = projects.map((p) => ({
        ...p,
        settings: next.projects[p.projectId] ?? { network: null, installScripts: null },
      }));
      return { ...view(), ...(applied ? { applied } : {}) };
    },
    runnerLog: async (backend, name) => mockRunnerLog(backend, name),
    setCredential: async (key, value) => {
      if (vercel.owns(key)) {
        const here = live.filter((s) => s.backend === MOCK_VERCEL).map((s) => s.name);
        const refused = vercel.scopeRefusal(key, value, here);
        if (refused) throw new Error(refused);
        vercel.setCredential(key, value);
      } else {
        token = value;
        lastTest = null;
      }
      return view();
    },
    removeCredential: async (key) => {
      if (vercel.owns(key)) {
        const here = live.filter((s) => s.backend === MOCK_VERCEL).map((s) => s.name);
        const refused = vercel.scopeRefusal(key, null, here);
        if (refused) throw new Error(refused);
        vercel.setCredential(key, null);
      } else {
        token = null;
        lastTest = null;
      }
      return view();
    },
    status: async (): Promise<HardenSandboxesStatus> => ({
      docker: {
        status: {
          backend: "docker",
          available: true,
          code: "ok",
          version: "29.6.0",
          reason: null,
          fix: null,
        },
        limits: { cpus: 2, memoryMb: 4096 },
        networkPolicy: "none",
      },
      backends: [backendStatus(false), vercel.status(false)],
      ledger: { state: "ok", reason: null },
    }),
    test: async (backend) => (backend === MOCK_VERCEL ? vercel.status(true) : backendStatus(true)),
    prepare: async (backend) => (backend === MOCK_VERCEL ? vercel.prepare() : idlePrepare(backend)),
    prepareStatus: async (backend) =>
      backend === MOCK_VERCEL ? vercel.prepareStatus() : idlePrepare(backend),
    sandboxes: async () => list(),
    // The mock's record of sandboxes that must stop always reads fine.
    repairMustStop: async () => ({ book: null }),
    // The mock holds no session until one is put in (`holds`); its holds file reads fine.
    securityHolds: async () => ({ holds, unreadable: false, remote: false }),
    liftSecurityHold: async (sessionId) => {
      holds = holds.filter((h) => h.sessionId !== sessionId);
      return { holds, unreadable: false, remote: false };
    },
    repairSecurityHolds: async () => ({ holds, unreadable: false, remote: false }),
    stop: async (_backend, name) => {
      live = live.map((s) =>
        s.name === name ? { ...s, state: "stopped", busy: false, runExpiresAt: null } : s,
      );
      return list();
    },
    remove: async (_backend, name, force) => {
      const work = unpushed.get(name);
      if (work && !force) {
        return {
          status: "kept_changes",
          message:
            "The container's clone has uncommitted changes in 2 files, so the container and its volume were kept",
          unpushed: work,
        };
      }
      live = live.filter((s) => s.name !== name);
      unpushed.delete(name);
      return {
        status: "removed",
        message: work ? "Deleted with the container: uncommitted changes in 2 files" : null,
        ...(work ? { unpushed: work } : {}),
      };
    },
    placements: async ({ projectId, role, provider }) =>
      role && role !== "agent" ? mockLockedPlacements(places()) : nextFor(projectId, provider),
    sessionPlacement: async (sessionId) => ({
      // One mock session runs in the scripted sandbox; the others on this computer.
      place: sessionId === MOCK_SANDBOXED_SESSION ? mockSessionPlace() : mockSessionHere(sessionId),
      next: nextFor("p-storefront"),
      pageDefault: defaultBackend,
    }),
    compute: async (query) => mockComputeReport(query),
    stats: async (sessionId) =>
      mockSandboxStats(
        sessionId,
        live.some((s) => s.sessionId === sessionId && s.state === "running"),
      ),
    startNewLedger: async () => ({
      ledger: { state: "ok", reason: null },
      readable: true,
      carried: [{ backend: "fake-sandbox", monthUsd: MOCK_MONTH_USD }],
    }),
    settleRun: async ({ amountUsd }) => mockSpend(20, MOCK_MONTH_USD + amountUsd),
  };
}

/** The scripted backend prepares nothing worth showing. */
function idlePrepare(backend: CloudBackendId): HardenPrepareStatus {
  return {
    backend,
    state: "idle",
    lines: [],
    startedAt: null,
    finishedAt: null,
    error: null,
    image: null,
  };
}

/** The mock session that runs in the scripted sandbox ("Fix the flaky checkout test"). */
export const MOCK_SANDBOXED_SESSION = "s-checkout";
