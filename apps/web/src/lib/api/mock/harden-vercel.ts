import {
  type CloudBackendSettings,
  type CloudBackendStatus,
  type CloudCapabilities,
  defaultCloudBackendSettings,
  type HardenPrepareStatus,
  type HardenSandboxBackendInfo,
  type HardenSandboxBackendStatus,
  type HardenSandboxSecretKey,
  VERCEL_CREDENTIAL_FIELDS,
  VERCEL_REGION_RATES,
  VERCEL_SETUP_GUIDE,
  VERCEL_SIZES,
} from "@codeden/contracts";
import { mockSpend } from "./harden-compute";

/**
 * Vercel Sandbox in the mock client (phase C7), with made-up values only: off until turned on,
 * three credentials, a test that reads a Pro plan (a token holding "wrong" is refused), and a
 * runner snapshot whose preparation advances one step each time the page polls it.
 */

export const MOCK_VERCEL = "vercel-sandbox" as const;

const CAPABILITIES: CloudCapabilities = {
  stdioLink: true,
  maxRunMs: 24 * 3_600_000,
  extendRun: true,
  stopKeeps: "disk",
  snapshots: true,
  fork: false,
  usage: { activeCpu: "after-run", memory: "after-run", network: "after-run", cost: "none" },
  processLogs: true,
  publicPorts: { max: 15, providerAuth: false },
  networkPolicy: "allow-list-live",
  credentialInjection: true,
  regions: VERCEL_REGION_RATES.map((r) => ({ id: r.id, label: r.label })),
  sizes: VERCEL_SIZES.map((s) => ({
    id: `${s.vcpus}vcpu`,
    vcpus: s.vcpus,
    memoryMb: s.memoryMb,
    label: `${s.vcpus} vCPU · ${s.memoryMb / 1024} GB`,
  })),
  arch: "x64",
};

/** The server's own fields and guide (the contracts hold them for both). */
const FIELDS = VERCEL_CREDENTIAL_FIELDS;

const STEPS = [
  "Making a builder sandbox from vercel/sandbox/node:24 in iad1",
  "Uploading the runner bundle (21 files, 4.8 MB)",
  "step: system packages",
  "step: runner bundle",
  "step: browser",
  "step: agent CLIs",
  "v24.22.3",
  "Saving the snapshot (this stops the builder)",
];

export class MockVercel {
  settings: CloudBackendSettings = defaultCloudBackendSettings(false);
  private readonly values = new Map<string, string>();
  private snapshots: HardenSandboxBackendInfo["snapshots"] = [];
  private tested: { status: CloudBackendStatus; at: string } | null = null;
  private progress: HardenPrepareStatus = {
    backend: MOCK_VERCEL,
    state: "idle",
    lines: [],
    startedAt: null,
    finishedAt: null,
    error: null,
    image: null,
    servedBy: { build: "package", version: "2026.0101.0000" },
    blocked: null,
  };

  owns(key: string): key is HardenSandboxSecretKey {
    return key.startsWith("harden.vercel.");
  }

  info(): HardenSandboxBackendInfo {
    return {
      backend: MOCK_VERCEL,
      label: "Vercel Sandbox",
      description:
        "Persistent cloud sandboxes on your Vercel team, billed to it. Off until you turn it on.",
      capabilities: CAPABILITIES,
      credentials: FIELDS.map((f) => ({ ...f, set: this.values.has(f.key) })),
      settings: this.settings,
      snapshots: this.snapshots,
      setupGuide: VERCEL_SETUP_GUIDE,
    };
  }

  /**
   * As the server: a team or project id that changes (or goes) while sandboxes are there is
   * refused with their names; once it changes, the prepared runner image is forgotten.
   */
  scopeRefusal(key: string, next: string | null, sandboxes: string[]): string | null {
    const field = FIELDS.find((f) => f.key === key);
    const current = this.values.get(key);
    if (!field?.scope || current === undefined || next?.trim() === current) return null;
    if (this.progress.state === "running") {
      return `Vercel Sandbox is preparing its runner image under the ${field.label} now. Nothing was changed; change it once that has finished.`;
    }
    if (sandboxes.length > 0) {
      return `${sandboxes.length} sandbox${sandboxes.length === 1 ? "" : "es"} of this install under the current ${field.label} (${sandboxes.join(", ")}). Delete them first in Live sandboxes on this page. Nothing was changed.`;
    }
    this.snapshots = [];
    return null;
  }

  save(next: CloudBackendSettings | undefined): void {
    if (!next) return;
    if (next.enabled !== this.settings.enabled) this.tested = null;
    this.settings = next;
  }

  setCredential(key: string, value: string | null): void {
    if (value === null) this.values.delete(key);
    else this.values.set(key, value);
    this.tested = null;
  }

  private check(): CloudBackendStatus {
    const base = { backend: MOCK_VERCEL, version: "SDK 5.0.0" };
    if (this.values.get("harden.vercel.token")?.includes("wrong")) {
      return {
        ...base,
        available: false,
        code: "signed_out",
        reason: "Vercel refused the token (401)",
        fix: "Replace the access token, or check the team and project IDs",
        detail: null,
      };
    }
    return {
      ...base,
      available: true,
      code: "ok",
      reason: null,
      fix: null,
      detail: "Pro plan: runs up to 24 h",
    };
  }

  status(test: boolean): HardenSandboxBackendStatus {
    const off = !this.settings.enabled;
    const missing = FIELDS.some((f) => !this.values.has(f.key));
    const spend = mockSpend(this.settings.monthlyCapUsd);
    if (off || missing) {
      return {
        backend: MOCK_VERCEL,
        state: off ? "off" : "not_set_up",
        status: {
          backend: MOCK_VERCEL,
          available: false,
          code: off ? "turned_off" : "not_configured",
          version: null,
          reason: off
            ? "Vercel Sandbox is turned off"
            : "Its access token, team ID and project ID aren't all set",
          fix: off ? "Turn it on in Settings › Sandboxes" : "Set them on Settings › Sandboxes",
        },
        testedAt: null,
        spend,
        running: 1,
      };
    }
    if (test || !this.tested) this.tested = { status: this.check(), at: new Date().toISOString() };
    const { status, at } = this.tested;
    return {
      backend: MOCK_VERCEL,
      state: status.available ? "available" : "signed_out",
      status,
      testedAt: at,
      spend,
      running: 1,
    };
  }

  prepare(): HardenPrepareStatus {
    if (this.progress.state !== "running") {
      this.progress = {
        ...this.progress,
        state: "running",
        lines: [STEPS[0] ?? ""],
        startedAt: new Date().toISOString(),
        finishedAt: null,
        error: null,
      };
    }
    return { ...this.progress };
  }

  /** Each poll moves a running preparation one step on, and the last one saves the snapshot. */
  prepareStatus(): HardenPrepareStatus {
    if (this.progress.state === "running") {
      const next = STEPS[this.progress.lines.length];
      if (next) {
        this.progress = { ...this.progress, lines: [...this.progress.lines, next] };
      } else {
        const image = "snap_mock_runner";
        this.progress = {
          ...this.progress,
          state: "done",
          lines: [...this.progress.lines, `Snapshot ${image} saved`],
          finishedAt: new Date().toISOString(),
          image,
        };
        this.snapshots = [
          {
            image,
            region: this.settings.region ?? "iad1",
            version: "0.7.12",
            digest: "mock",
            createdAt: new Date().toISOString(),
            sizeBytes: 1_480_000_000,
          },
        ];
      }
    }
    return { ...this.progress };
  }
}
