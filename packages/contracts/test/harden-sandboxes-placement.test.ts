import { describe, expect, it } from "vitest";
import {
  type CloudCapabilities,
  HardenPlacement,
  HardenPlacementCode,
  HardenPlacements,
  HardenPlacementsQuery,
  HardenSessionPlace,
  HardenSessionPlacement,
  HardenSessionPlacementsFile,
  StartSessionRequest,
} from "../src";

/** Cloud sandboxes phase C3: the "Runs on" picker's shapes round-trip and validate. */

const capabilities: CloudCapabilities = {
  stdioLink: true,
  maxRunMs: 45 * 60_000,
  extendRun: true,
  stopKeeps: "disk",
  snapshots: false,
  fork: false,
  usage: { activeCpu: "after-run", memory: "none", network: "none", cost: "none" },
  processLogs: false,
  publicPorts: { max: 0, providerAuth: false },
  networkPolicy: "allow-list",
  credentialInjection: false,
  regions: [{ id: "test-1", label: "Test region" }],
  sizes: [{ id: "small", vcpus: 2, memoryMb: 4096, label: "2 vCPU, 4 GB" }],
  arch: "x64",
};

const here: HardenPlacement = {
  backend: "local",
  label: "This computer",
  where: "this-computer",
  available: true,
  code: "ok",
  reason: null,
  fix: null,
  fixPage: null,
  region: null,
  size: null,
  capabilities: null,
  network: null,
  hourlyUsd: null,
};

const cloud: HardenPlacement = {
  backend: "fake-sandbox",
  label: "Scripted sandbox",
  where: "cloud",
  available: false,
  code: "not_configured",
  reason: "Scripted sandbox isn't set up: Test token isn't set",
  fix: "Set it in Settings › Sandboxes",
  fixPage: "sandboxes",
  region: "test-1",
  size: capabilities.sizes[0] ?? null,
  capabilities,
  network: "restricted",
  hourlyUsd: 0.21,
};

describe("HardenPlacements", () => {
  it("round-trips the places a project's sessions can run", () => {
    const value: HardenPlacements = {
      projectId: "p1",
      placements: [here, cloud],
      defaultBackend: "local",
      locked: null,
      notice: "Your personal agent settings don't come along to a sandbox.",
    };
    expect(HardenPlacements.parse(JSON.parse(JSON.stringify(value)))).toEqual(value);
  });

  it("names every code a place can have, a backend's and the picker's own", () => {
    for (const code of ["ok", "daemon_down", "turned_off", "signed_out", "unsupported_project"]) {
      expect(HardenPlacementCode.safeParse(code).success).toBe(true);
    }
    for (const code of ["needs_credentials", "role_locked", "cap_reached"]) {
      expect(HardenPlacementCode.safeParse(code).success).toBe(true);
    }
    expect(HardenPlacement.safeParse({ ...here, code: "somewhere" }).success).toBe(false);
  });

  it("refuses a place that isn't a backend and a negative estimate", () => {
    expect(HardenPlacement.safeParse({ ...cloud, backend: "elsewhere" }).success).toBe(false);
    expect(HardenPlacement.safeParse({ ...cloud, hourlyUsd: -1 }).success).toBe(false);
  });

  it("takes the query's role as an agent's unless it says otherwise", () => {
    expect(HardenPlacementsQuery.parse({ projectId: "p1" })).toEqual({
      projectId: "p1",
      role: "agent",
    });
    expect(HardenPlacementsQuery.safeParse({ projectId: "p1", role: "boss" }).success).toBe(false);
  });
});

describe("HardenSessionPlacement", () => {
  it("round-trips a running session's place and the places for the next ones", () => {
    const place: HardenSessionPlace = {
      sessionId: "s1",
      backend: "fake-sandbox",
      label: "Scripted sandbox",
      where: "cloud",
      status: "placed",
      sandbox: "codeharden-s1",
      state: "running",
      region: "test-1",
      sizeLabel: "2 vCPU, 4 GB",
      runStartedAt: "2026-11-28T10:00:00.000Z",
      runExpiresAt: "2026-11-28T10:45:00.000Z",
      costUsd: 0.12,
      costSource: "estimated",
    };
    const value: HardenSessionPlacement = {
      place,
      next: {
        projectId: "p1",
        placements: [here],
        defaultBackend: "local",
        locked: null,
        notice: "n",
      },
      pageDefault: "local",
    };
    expect(HardenSessionPlacement.parse(JSON.parse(JSON.stringify(value)))).toEqual(value);
    expect(HardenSessionPlace.safeParse({ ...place, status: "moving" }).success).toBe(false);
  });
});

describe("hardenPlacement on a start", () => {
  it("is kept on upstream's start request, and only a known backend is", () => {
    const req = StartSessionRequest.parse({ projectId: "p1", hardenPlacement: "fake-sandbox" });
    expect(req.hardenPlacement).toBe("fake-sandbox");
    expect(StartSessionRequest.parse({ projectId: "p1" }).hardenPlacement).toBeUndefined();
    expect(
      StartSessionRequest.safeParse({ projectId: "p1", hardenPlacement: "moon" }).success,
    ).toBe(false);
  });
});

describe("HardenSessionPlacementsFile", () => {
  it("round-trips, and refuses an unknown place or version", () => {
    const value: HardenSessionPlacementsFile = {
      version: 1,
      sessions: { s1: "fake-sandbox", s2: "local" },
    };
    expect(HardenSessionPlacementsFile.parse(JSON.parse(JSON.stringify(value)))).toEqual(value);
    expect(
      HardenSessionPlacementsFile.safeParse({ version: 1, sessions: { s1: "moon" } }).success,
    ).toBe(false);
    expect(HardenSessionPlacementsFile.safeParse({ version: 2, sessions: {} }).success).toBe(false);
  });
});
