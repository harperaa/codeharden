import { describe, expect, it } from "vitest";
import {
  CloudCredentialField,
  CloudSetupGuide,
  CloudSetupLink,
  HardenSandboxBackendInfo,
  VERCEL_CREDENTIAL_FIELDS,
  VERCEL_SETUP_GUIDE,
} from "../src";

/**
 * A cloud backend's setup guide and its "where" credentials (`scope`) on Settings › Sandboxes:
 * they round-trip, a link is only ever an https address, and Vercel's guide and fields are valid
 * and say what the owner asked for (a project made only for this app, its ids, a team token).
 */

describe("a setup guide", () => {
  it("round-trips on a backend's info, and an older server's answer without one still reads", () => {
    const info = {
      backend: "vercel-sandbox",
      label: "Vercel Sandbox",
      description: null,
      capabilities: {
        stdioLink: true,
        maxRunMs: null,
        extendRun: false,
        stopKeeps: "disk",
        snapshots: true,
        fork: false,
        usage: { activeCpu: "none", memory: "none", network: "none", cost: "none" },
        processLogs: false,
        publicPorts: { max: 0, providerAuth: false },
        networkPolicy: "allow-list",
        credentialInjection: false,
        regions: [],
        sizes: [{ id: "2vcpu", vcpus: 2, memoryMb: 4096, label: "2 vCPU · 4 GB" }],
        arch: "x64",
      },
      credentials: VERCEL_CREDENTIAL_FIELDS.map((f) => ({ ...f, set: false })),
      settings: {
        enabled: false,
        region: null,
        sizeId: null,
        runCapMinutes: null,
        concurrency: 2,
        idleStopMinutes: 5,
        waitingStopMinutes: 5,
        network: "restricted",
        extraHosts: [],
        monthlyCapUsd: 25,
        hourlyWarnUsd: 1,
        publicLinks: false,
        publicLinkMinutes: 60,
      },
      snapshots: [],
      setupGuide: VERCEL_SETUP_GUIDE,
    };
    const parsed = HardenSandboxBackendInfo.parse(JSON.parse(JSON.stringify(info)));
    expect(parsed.setupGuide).toEqual(VERCEL_SETUP_GUIDE);
    expect(parsed.credentials.map((c) => c.scope ?? false)).toEqual([false, true, true]);

    const { setupGuide: _, ...older } = info;
    const olderCredentials = older.credentials.map(({ scope: __, ...f }) => f);
    const read = HardenSandboxBackendInfo.parse({ ...older, credentials: olderCredentials });
    expect(read.setupGuide).toBeUndefined();
    expect(read.credentials.every((c) => c.scope === undefined)).toBe(true);
  });

  it("links only to https addresses", () => {
    expect(
      CloudSetupLink.safeParse({ label: "Docs", url: "https://vercel.com/docs" }).success,
    ).toBe(true);
    for (const url of [
      "http://vercel.com/docs",
      "javascript:alert(1)",
      "file:///etc/passwd",
      "vercel.com",
    ]) {
      expect(CloudSetupLink.safeParse({ label: "Docs", url }).success).toBe(false);
    }
  });

  it("needs a step, and no more than twelve", () => {
    expect(CloudSetupGuide.safeParse({ title: "Set up", steps: [] }).success).toBe(false);
    const step = { title: "One", detail: null, command: null, links: [] };
    expect(
      CloudSetupGuide.safeParse({ title: "Set up", steps: Array(13).fill(step) }).success,
    ).toBe(false);
  });
});

describe("Vercel's guide and fields", () => {
  it("are valid, and only the team and the project say where sandboxes are made", () => {
    expect(CloudSetupGuide.parse(VERCEL_SETUP_GUIDE)).toEqual(VERCEL_SETUP_GUIDE);
    for (const field of VERCEL_CREDENTIAL_FIELDS) CloudCredentialField.parse(field);
    expect(VERCEL_CREDENTIAL_FIELDS.filter((f) => f.scope).map((f) => f.key)).toEqual([
      "harden.vercel.team-id",
      "harden.vercel.project-id",
    ]);
  });

  it("start with a project made only for this app, with an empty-project command and a team placeholder", () => {
    const [first, projectId, teamId, token, last] = VERCEL_SETUP_GUIDE.steps;
    expect(first?.title).toMatch(/^Make a Vercel project only for /);
    expect(first?.command).toMatch(/^npx vercel project create [a-z0-9._-]+ --scope <your-team>$/);
    expect(projectId?.detail).toContain("Settings › General › Project ID");
    expect(teamId?.detail).toContain("Settings › General › Team ID");
    expect(token?.detail).toContain("vercel.com/account/tokens");
    expect(last?.title).toContain("Prepare now");
    // Placeholders only: no team or project name of anyone's.
    expect(JSON.stringify(VERCEL_SETUP_GUIDE)).not.toMatch(/projects"|harper/i);
  });
});
