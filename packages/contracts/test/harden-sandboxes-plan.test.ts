import { describe, expect, it } from "vitest";
import {
  CloudAccountPlan,
  CloudBackendSettings,
  defaultCloudBackendSettings,
  effectiveCloudPlan,
  HardenSandboxBackendStatus,
} from "../src";

/** A backend account's plan: read, stated by a person, or neither (cautious). */

const PLAN: CloudAccountPlan = {
  options: [
    { id: "hobby", label: "Hobby" },
    { id: "pro", label: "Pro" },
  ],
  read: null,
  readFailure: "Vercel refused to show the team's details to this token (403, 403).",
  stated: "pro",
  effective: "pro",
  source: "stated",
  effect: "Sets how data transfer is priced and the longest run.",
};

describe("the account plan", () => {
  it("round-trips, on its own and in a backend's status", () => {
    expect(CloudAccountPlan.parse(JSON.parse(JSON.stringify(PLAN)))).toEqual(PLAN);
    const status = {
      backend: "vercel-sandbox",
      state: "available",
      status: {
        backend: "vercel-sandbox",
        available: true,
        code: "ok",
        version: null,
        reason: null,
        fix: null,
      },
      testedAt: null,
      plan: PLAN,
    };
    expect(HardenSandboxBackendStatus.parse(status).plan).toEqual(PLAN);
    // A server before it was kept sends none.
    const { plan: _plan, ...before } = status;
    expect(HardenSandboxBackendStatus.parse(before).plan).toBeUndefined();
  });

  it("refuses an id that isn't a plain plan name", () => {
    expect(CloudAccountPlan.safeParse({ ...PLAN, stated: "Pro Plan!" }).success).toBe(false);
  });

  it("the read plan wins, then the stated one, else unknown", () => {
    expect(effectiveCloudPlan("pro", "hobby")).toEqual({ effective: "pro", source: "read" });
    expect(effectiveCloudPlan(null, "hobby")).toEqual({ effective: "hobby", source: "stated" });
    expect(effectiveCloudPlan(null, null)).toEqual({ effective: null, source: "unknown" });
  });

  it("a backend's settings keep a stated plan, and older settings have none", () => {
    const settings = { ...defaultCloudBackendSettings(true), statedPlan: "pro" };
    expect(CloudBackendSettings.parse(settings).statedPlan).toBe("pro");
    expect(
      CloudBackendSettings.parse(defaultCloudBackendSettings(true)).statedPlan,
    ).toBeUndefined();
  });
});
