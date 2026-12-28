import { describe, expect, it } from "vitest";
import {
  defaultSettings,
  HardenDecisionStyle,
  HardenSettings,
  SessionOptions,
  Settings,
} from "../src";

describe("Settings.harden.decisionStyle", () => {
  it("defaults to resolve, so settings files written before it existed get the rule", () => {
    expect(defaultSettings().harden).toEqual({
      decisionStyle: "resolve",
      factoryAppPreview: false,
      factoryCheckoutFollows: false,
      antigravity: false,
      antigravityWorkspaceConfig: false,
      storageBudgetSet: false,
    });
    expect(Settings.parse({ followups: { enabled: false } }).harden.decisionStyle).toBe("resolve");
    expect(Settings.parse({ harden: {} }).harden.decisionStyle).toBe("resolve");
  });

  it("round-trips both styles through JSON", () => {
    for (const decisionStyle of HardenDecisionStyle.options) {
      const parsed = Settings.parse({ harden: { decisionStyle } });
      expect(parsed.harden.decisionStyle).toBe(decisionStyle);
      expect(Settings.parse(JSON.parse(JSON.stringify(parsed)))).toEqual(parsed);
    }
  });

  it("keeps the factory's app preview and the checkout's fast-forward off until turned on", () => {
    expect(Settings.parse({ harden: { decisionStyle: "report_all" } }).harden).toMatchObject({
      factoryAppPreview: false,
      factoryCheckoutFollows: false,
    });
    const on = Settings.parse({
      harden: { factoryAppPreview: true, factoryCheckoutFollows: true },
    });
    expect(on.harden).toMatchObject({ factoryAppPreview: true, factoryCheckoutFollows: true });
    expect(Settings.parse(JSON.parse(JSON.stringify(on)))).toEqual(on);
    expect(HardenSettings.safeParse({ factoryAppPreview: "yes" }).success).toBe(false);
  });

  it("keeps Antigravity, and a repository's agent config, off until turned on", () => {
    const on = Settings.parse({ harden: { antigravity: true, antigravityWorkspaceConfig: true } });
    expect(on.harden).toMatchObject({ antigravity: true, antigravityWorkspaceConfig: true });
    expect(Settings.parse(JSON.parse(JSON.stringify(on)))).toEqual(on);
    expect(HardenSettings.safeParse({ antigravity: 1 }).success).toBe(false);
  });

  it("carries the person's allowance of a repository's agent config to the runner", () => {
    const base = { sessionId: "s1", role: "agent", cwd: "/work", autonomy: "auto" } as const;
    expect(SessionOptions.parse(base).hardenWorkspaceConfig).toBeUndefined();
    const allowed = SessionOptions.parse({ ...base, hardenWorkspaceConfig: true });
    expect(SessionOptions.parse(JSON.parse(JSON.stringify(allowed)))).toEqual(allowed);
    expect(allowed.hardenWorkspaceConfig).toBe(true);
    expect(SessionOptions.safeParse({ ...base, hardenWorkspaceConfig: "yes" }).success).toBe(false);
  });

  it("rejects an unknown style", () => {
    expect(HardenSettings.safeParse({ decisionStyle: "quiet" }).success).toBe(false);
    expect(Settings.safeParse({ harden: { decisionStyle: "" } }).success).toBe(false);
  });
});
