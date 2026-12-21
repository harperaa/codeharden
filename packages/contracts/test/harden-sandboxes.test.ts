import { describe, expect, it } from "vitest";
import {
  CloudBackendStatus,
  CloudCapabilities,
  CloudSandboxSpec,
  CloudSandboxSummary,
  HARDEN_SANDBOX_BACKEND_IDS,
  HardenSandboxRef,
  hardenSandboxRefFor,
  isCloudBackendId,
  NO_CLOUD_USAGE,
  ProjectExecutionBackend,
  RunnerBackendId,
  SandboxRef,
  sandboxRefFor,
} from "../src";

/** Cloud sandboxes phase C1 (#64): the fork's contracts round-trip and widen upstream's. */

const capabilities: CloudCapabilities = {
  stdioLink: true,
  maxRunMs: 45 * 60_000,
  extendRun: true,
  stopKeeps: "disk",
  snapshots: true,
  fork: false,
  usage: { activeCpu: "after-run", memory: "after-run", network: "after-run", cost: "none" },
  processLogs: true,
  publicPorts: { max: 4, providerAuth: false },
  networkPolicy: "allow-list-live",
  credentialInjection: true,
  regions: [{ id: "iad1", label: "Washington, D.C." }],
  sizes: [{ id: "2", vcpus: 2, memoryMb: 4096, label: "2 vCPU, 4 GB" }],
  arch: "x64",
};

const summary: CloudSandboxSummary = {
  backend: "vercel-sandbox",
  name: "sbx_123",
  recordId: "rec-1",
  sessionId: "s-1",
  projectId: "p-1",
  state: "running",
  region: "iad1",
  vcpus: 2,
  memoryMb: 4096,
  createdAt: "2026-11-28T10:00:00.000Z",
  runStartedAt: "2026-11-28T10:00:00.000Z",
  runExpiresAt: "2026-11-28T10:45:00.000Z",
  usage: { ...NO_CLOUD_USAGE, activeCpuMs: 1200 },
  costUsd: 0.01,
  costSource: "estimated",
  version: "0.7.10",
  installId: "install-1",
};

const roundTrip = <T>(schema: { parse: (v: unknown) => T }, value: T) =>
  expect(schema.parse(JSON.parse(JSON.stringify(value)))).toEqual(value);

describe("cloud sandbox contracts", () => {
  it("round-trip", () => {
    roundTrip(CloudCapabilities, capabilities);
    roundTrip(CloudSandboxSummary, summary);
    roundTrip(CloudSandboxSpec, {
      recordId: "rec-1",
      sessionId: "s-1",
      projectId: "p-1",
      image: "snap_1",
      size: capabilities.sizes[0] as CloudCapabilities["sizes"][number],
      region: null,
      labels: { "codeharden.record": "rec-1" },
      fake: false,
      network: { mode: "restricted", hosts: ["github.com"] },
    });
    roundTrip(CloudBackendStatus, {
      backend: "fake-sandbox",
      available: false,
      code: "signed_out",
      version: null,
      reason: "The token was refused",
      fix: "Set a new token in Settings › Sandboxes",
    });
    roundTrip(HardenSandboxRef, hardenSandboxRefFor("fake-sandbox", "ch-1"));
  });

  it("refuse what isn't theirs", () => {
    expect(CloudCapabilities.safeParse({ ...capabilities, sizes: [] }).success).toBe(false);
    expect(CloudSandboxSummary.safeParse({ ...summary, backend: "docker" }).success).toBe(false);
    expect(CloudSandboxSummary.safeParse({ ...summary, state: "paused" }).success).toBe(false);
    expect(
      CloudBackendStatus.safeParse({
        backend: "fake-sandbox",
        available: true,
        code: "broken",
        version: null,
        reason: null,
        fix: null,
      }).success,
    ).toBe(false);
  });

  it("a summary without an install label reads as none (never this install's)", () => {
    const { installId: _i, ...unlabelled } = summary;
    expect(CloudSandboxSummary.parse(unlabelled).installId).toBeNull();
  });

  it("pin the fork's own backend ids, which upstream's enum tests only spread", () => {
    // Upstream's `execution.test.ts` and `runners.test.ts` spread this list, so they can't
    // catch a change to it: this does. Adding or renaming a backend changes this line on purpose.
    expect(HARDEN_SANDBOX_BACKEND_IDS).toEqual([
      "fake-sandbox",
      "vercel-sandbox",
      "cloudflare-sandbox",
    ]);
    // Upstream's own backends first (Box from upstream 0.8 on), then the fork's, in this order.
    const upstream = ProjectExecutionBackend.options.filter((id) => !isCloudBackendId(id));
    expect(["local,docker", "local,docker,upstash-box"]).toContain(upstream.join(","));
    expect(ProjectExecutionBackend.options).toEqual([
      ...upstream,
      "fake-sandbox",
      "vercel-sandbox",
      "cloudflare-sandbox",
    ]);
    expect(RunnerBackendId.options).toEqual([
      "local",
      "docker",
      "upstash-box",
      "fake-sandbox",
      "vercel-sandbox",
      "cloudflare-sandbox",
    ]);
  });

  it("widen upstream's backends and make SandboxRef a union", () => {
    for (const id of HARDEN_SANDBOX_BACKEND_IDS) {
      expect(ProjectExecutionBackend.parse(id)).toBe(id);
      // The runner's `--backend` parses with this enum.
      expect(RunnerBackendId.parse(id)).toBe(id);
      expect(isCloudBackendId(id)).toBe(true);
    }
    expect(isCloudBackendId("docker")).toBe(false);
    expect(SandboxRef.parse(sandboxRefFor("codeden-x"))).toEqual({
      backend: "docker",
      container: "codeden-x",
      volume: "codeden-x-data",
    });
    expect(SandboxRef.parse(hardenSandboxRefFor("vercel-sandbox", "sbx_1"))).toEqual({
      backend: "vercel-sandbox",
      container: "sbx_1",
      volume: "sbx_1-disk",
    });
    // Upstream's Box sandboxes are refs of its own once it has Box (upstream 0.8 on).
    const box = (ProjectExecutionBackend.options as readonly string[]).includes("upstash-box");
    expect(
      SandboxRef.safeParse({ backend: "upstash-box", container: "a", volume: "b" }).success,
    ).toBe(box);
    expect(
      SandboxRef.safeParse({ backend: "elsewhere", container: "a", volume: "b" }).success,
    ).toBe(false);
  });
});
