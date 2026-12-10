import { describe, expect, it } from "vitest";
import {
  HARDEN_PLACEHOLDER,
  HARDEN_PROVIDER_SIGN_IN,
  HARDEN_PROXY_KEYS,
  HardenKeyDeliveryView,
  HardenPolicyApplied,
  HardenRunnerLog,
  HardenSignInFile,
  hardenProxyKey,
  SetHardenKeyDelivery,
} from "../src";

describe("credentials at the provider's proxy (C8)", () => {
  it("round-trips the delivery switch, the view, what a change applied and the runner log", () => {
    const view = {
      mode: "proxy",
      proxy: "available",
      reason: null,
      note: "Checked with Codex",
      backends: ["Vercel Sandbox"],
      swapSeenAt: null,
    };
    expect(HardenKeyDeliveryView.parse(view)).toEqual(view);
    expect(SetHardenKeyDelivery.parse({ mode: "link" })).toEqual({ mode: "link" });
    expect(() => SetHardenKeyDelivery.parse({ mode: "env" })).toThrow();
    const applied = {
      running: 1,
      stopped: 2,
      failed: [{ name: "ch-x", reason: "no", stopped: true }],
    };
    expect(HardenPolicyApplied.parse(applied)).toEqual(applied);
    const log = {
      backend: "vercel-sandbox",
      name: "ch-x",
      lines: ["runner: started"],
      truncated: false,
      redacted: 0,
      readAt: "2026-11-29T00:00:00.000Z",
    };
    expect(HardenRunnerLog.parse(log)).toEqual(log);
    expect(() => HardenRunnerLog.parse({ ...log, lines: Array(401).fill("x") })).toThrow();
  });

  it("a sign-in file from before C8 reads with every key over the link", () => {
    const old = { providers: { codex: { use: "default", storedAt: {} } } };
    expect(HardenSignInFile.parse(old).providers.codex?.delivery).toBe("link");
  });

  it("only API keys are injected, each an option of the sign-in table, never a subscription token", () => {
    for (const spec of HARDEN_PROXY_KEYS) {
      const option = HARDEN_PROVIDER_SIGN_IN.find(
        (p) => p.provider === spec.provider,
      )?.options.find((o) => o.id === spec.option);
      expect(option, `${spec.provider}/${spec.option}`).toBeDefined();
      expect(option?.lifetimeDays).toBeUndefined();
      // Each host it injects at is one its sessions' sandboxes allow.
      const hosts = HARDEN_PROVIDER_SIGN_IN.find((p) => p.provider === spec.provider)?.apiHosts;
      for (const host of spec.hosts) expect(hosts).toContain(host);
      expect(spec.probe.absentStatus).toBe(401);
    }
    expect(hardenProxyKey("claude", "subscription-token")).toBeUndefined();
  });

  it("a placeholder is 48 hex digits after its prefix", () => {
    expect(HARDEN_PLACEHOLDER.test(`ch-ph-${"a".repeat(48)}`)).toBe(true);
    expect(HARDEN_PLACEHOLDER.test("ch-ph-short")).toBe(false);
  });
});
