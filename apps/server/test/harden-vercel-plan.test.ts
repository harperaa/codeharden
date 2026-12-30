import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type CloudBackendSettings, defaultCloudBackendSettings } from "@codeden/contracts";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { loosenedSettings } from "../src/harden/sandboxes/access";
import { VercelSandboxDriver } from "../src/harden/sandboxes/drivers/vercel/driver";
import { readVercelPlan, VercelPlanUnread } from "../src/harden/sandboxes/drivers/vercel/plan";
import { FakeVercel } from "./support/fake-vercel";

/**
 * The team's plan (review of the first Vercel sessions, 2026-12-01): the owner's team is Pro, but
 * the app couldn't read it, so it priced data transfer at $0.15/GB and capped runs at 45 minutes.
 * The plan is read by two documented calls; while it can't be, a person states it, and it is used
 * exactly as a read one; a read plan always wins; with neither, the driver stays cautious.
 */

const TEAM = "team_test";

/** A scripted `fetch`: an answer per path, as Vercel would give it. */
function fetcher(answers: Record<string, { status: number; body?: unknown }>) {
  const calls: string[] = [];
  const fn = (async (url: string | URL) => {
    const path = new URL(String(url)).pathname + new URL(String(url)).search;
    calls.push(path);
    const answer = answers[path] ?? { status: 404 };
    return new Response(JSON.stringify(answer.body ?? {}), { status: answer.status });
  }) as typeof fetch;
  return { fn, calls };
}

describe("reading the plan", () => {
  it("from Get a Team", async () => {
    const f = fetcher({
      [`/v2/teams/${TEAM}`]: { status: 200, body: { billing: { plan: "pro" } } },
    });
    expect(await readVercelPlan(f.fn, { token: "t", teamId: TEAM })).toBe("pro");
    expect(f.calls).toEqual([`/v2/teams/${TEAM}`]);
  });

  it("from List all teams when Get a Team is refused", async () => {
    const f = fetcher({
      [`/v2/teams/${TEAM}`]: { status: 403 },
      "/v2/teams?limit=100": {
        status: 200,
        body: {
          teams: [
            { id: "team_other", billing: { plan: "hobby" } },
            { id: TEAM, billing: { plan: "pro" } },
          ],
        },
      },
    });
    expect(await readVercelPlan(f.fn, { token: "t", teamId: TEAM })).toBe("pro");
  });

  it("names both statuses when neither answers", async () => {
    const f = fetcher({
      [`/v2/teams/${TEAM}`]: { status: 403 },
      "/v2/teams?limit=100": { status: 403 },
    });
    const error = await readVercelPlan(f.fn, { token: "t", teamId: TEAM }).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(VercelPlanUnread);
    expect((error as VercelPlanUnread).statuses).toEqual([403, 403]);
  });
});

describe("the plan in use", () => {
  let dir: string;
  let fake: FakeVercel;
  let stated: string | null;
  let driver: VercelSandboxDriver;
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "harden-vercel-plan-"));
    fake = new FakeVercel(join(dir, "cloud"));
    stated = null;
    const secrets: Record<string, string> = {
      "harden.vercel.token": "vcp_FAKE-plan-token",
      "harden.vercel.team-id": TEAM,
      "harden.vercel.project-id": "prj_test",
    };
    driver = new VercelSandboxDriver({
      root: join(dir, "driver"),
      env: { secret: async (key) => secrets[key] ?? null },
      installId: "install-plan",
      clients: fake.clients,
      snapshots: () => ({ list: () => [], set: () => undefined }),
      statedPlan: () => stated,
      sleep: async () => undefined,
    });
  });
  afterEach(async () => {
    await fake.close();
    rmSync(dir, { recursive: true, force: true });
  });

  it("read: transfer included on Pro, 24-hour runs", async () => {
    fake.plan = "pro";
    expect((await driver.test()).detail).toBe("Pro plan: runs up to 24 h");
    expect(driver.transferGbUsd("iad1")).toBe(0);
    expect(driver.capabilities().maxRunMs).toBe(24 * 3_600_000);
    expect(driver.plan()).toMatchObject({ read: "pro", effective: "pro", source: "read" });
  });

  it("unknown and not stated: cautious, as before (the region's transfer rate, 45 minutes)", async () => {
    fake.plan = null;
    expect((await driver.test()).detail).toMatch(/plan couldn't be read/);
    expect(driver.transferGbUsd("iad1")).toBe(0.15);
    expect(driver.capabilities().maxRunMs).toBe(45 * 60_000);
    expect(driver.capabilities().sizes.map((s) => s.vcpus)).toEqual([1, 2, 4]);
    expect(driver.plan()).toMatchObject({
      read: null,
      stated: null,
      effective: null,
      source: "unknown",
    });
  });

  it("stated while it can't be read: used exactly as a read plan, and labelled so", async () => {
    fake.plan = null;
    stated = "pro";
    expect((await driver.test()).detail).toBe("Pro plan (stated by you): runs up to 24 h");
    expect(driver.transferGbUsd("iad1")).toBe(0);
    expect(driver.capabilities().maxRunMs).toBe(24 * 3_600_000);
    expect(driver.capabilities().sizes.map((s) => s.vcpus)).toEqual([1, 2, 4, 8]);
    expect(driver.plan()).toMatchObject({
      read: null,
      stated: "pro",
      effective: "pro",
      source: "stated",
    });
    // Enterprise pays the region's rate for transfer.
    stated = "enterprise";
    expect(driver.transferGbUsd("iad1")).toBe(0.15);
  });

  it("a read plan replaces a stated one as soon as it is read", async () => {
    fake.plan = null;
    stated = "hobby";
    await driver.test();
    expect(driver.capabilities().maxRunMs).toBe(45 * 60_000);
    fake.plan = "pro";
    await driver.test();
    expect(driver.plan()).toMatchObject({
      read: "pro",
      stated: "hobby",
      effective: "pro",
      source: "read",
    });
    expect(driver.capabilities().maxRunMs).toBe(24 * 3_600_000);
  });

  it("a stated plan the driver doesn't know counts as not stated", async () => {
    fake.plan = null;
    stated = "platinum";
    await driver.test();
    expect(driver.plan().effective).toBeNull();
    expect(driver.transferGbUsd("iad1")).toBe(0.15);
  });
});

describe("who may state it", () => {
  const was = defaultCloudBackendSettings(true);
  const before = {
    backend: () => was,
    project: () => ({ network: null, installScripts: null }),
  };
  const req = (patch: Partial<CloudBackendSettings>, from: CloudBackendSettings = was) => ({
    defaultBackend: "local" as const,
    backends: { "vercel-sandbox": { ...from, ...patch } },
    projects: {},
  });
  const label = () => "Vercel Sandbox";

  it("stating or changing it is this computer's; clearing it isn't", () => {
    expect(loosenedSettings(before, req({ statedPlan: "pro" }), label)).toEqual([
      "stating Vercel Sandbox's plan",
    ]);
    const statedBefore = { ...before, backend: () => ({ ...was, statedPlan: "pro" }) };
    expect(loosenedSettings(statedBefore, req({ statedPlan: "pro" }), label)).toEqual([]);
    expect(loosenedSettings(statedBefore, req({ statedPlan: null }), label)).toEqual([]);
    expect(loosenedSettings(statedBefore, req({ statedPlan: "enterprise" }), label)).toHaveLength(
      1,
    );
  });
});
