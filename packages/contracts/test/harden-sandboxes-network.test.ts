import { describe, expect, it } from "vitest";
import {
  CloudNetworkPolicy,
  CloudSandboxSpec,
  HARDEN_PROVIDER_SIGN_IN,
  HARDEN_SANDBOX_BASE_HOSTS,
  HARDEN_SANDBOX_SECRET_KEYS,
  HardenNetworkCommand,
  hardenSandboxPrice,
  isPlainHostname,
  RunnerCommand,
  restrictedNetwork,
  VERCEL_REGION_RATES,
} from "../src";

/** The restricted network (design §9.3) and Vercel's contract pieces (phase C7). */
describe("the restricted network", () => {
  it("lists exact hostnames only, each once", () => {
    for (const host of HARDEN_SANDBOX_BASE_HOSTS) expect(isPlainHostname(host)).toBe(true);
    expect(new Set(HARDEN_SANDBOX_BASE_HOSTS).size).toBe(HARDEN_SANDBOX_BASE_HOSTS.length);
    for (const spec of HARDEN_PROVIDER_SIGN_IN) {
      for (const host of spec.apiHosts) expect(isPlainHostname(host)).toBe(true);
    }
  });

  it("joins the base list, the provider's hosts and the person's, sorted and once each", () => {
    const policy = restrictedNetwork({
      providerHosts: ["api.anthropic.com", "github.com"],
      extraHosts: ["mirror.example.com"],
    });
    if (policy.mode !== "restricted") throw new Error("not restricted");
    expect(policy.hosts).toContain("api.anthropic.com");
    expect(policy.hosts).toContain("mirror.example.com");
    expect(policy.hosts.filter((h) => h === "github.com")).toHaveLength(1);
    expect([...policy.hosts].sort()).toEqual(policy.hosts);
  });

  it("refuses wildcards and addresses, and a spec without a policy allows nothing", () => {
    const bad = { mode: "restricted", hosts: ["*.example.com"] };
    expect(CloudNetworkPolicy.safeParse(bad).success).toBe(false);
    expect(CloudNetworkPolicy.safeParse({ mode: "restricted", hosts: ["10.0.0.1"] }).success).toBe(
      false,
    );
    const spec = CloudSandboxSpec.parse({
      recordId: "r-1",
      sessionId: "s-1",
      projectId: "p-1",
      image: "snap",
      size: { id: "1", vcpus: 1, memoryMb: 2048, label: "1 vCPU" },
      region: null,
      labels: {},
    });
    expect(spec.network).toEqual({ mode: "restricted", hosts: [] });
  });

  it("carries the notice to the runner as a command of its own", () => {
    const command = { name: "harden.network", notice: "restricted" } as const;
    expect(HardenNetworkCommand.parse(command)).toEqual(command);
    expect(RunnerCommand.parse(command)).toEqual(command);
    expect(RunnerCommand.parse({ name: "harden.network", notice: null })).toBeTruthy();
  });
});

describe("Vercel Sandbox", () => {
  it("keeps its token, team and project in the keychain keys the page sets", () => {
    for (const key of [
      "harden.vercel.token",
      "harden.vercel.team-id",
      "harden.vercel.project-id",
    ]) {
      expect(HARDEN_SANDBOX_SECRET_KEYS).toContain(key);
    }
  });

  it("prices every region it offers, and the provider's default as iad1", () => {
    for (const rate of VERCEL_REGION_RATES) {
      expect(hardenSandboxPrice("vercel-sandbox", rate.id)?.activeCpuHourUsd).toBe(rate.cpuHour);
    }
    expect(hardenSandboxPrice("vercel-sandbox", null)?.memoryGbHourUsd).toBe(0.0212);
    expect(hardenSandboxPrice("vercel-sandbox", "zzz9")).toBeNull();
    expect(VERCEL_REGION_RATES).toHaveLength(19);
  });
});
