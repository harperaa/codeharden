import { describe, expect, it } from "vitest";
import {
  HARDEN_ANTIGRAVITY_OFF,
  hardenProviderGate,
  hardenSessionOptions,
} from "../src/harden/agent-clis";

/**
 * Antigravity CLI stays off in CodeHarden until a person turns it on, and a repository's own
 * agent config is used only once the person allowed it (`docs/harden/UPSTREAM-DEVIATIONS.md`).
 * Both are read where every session start and resume builds its options (`launcher.ts`).
 */

const off = { antigravity: false, antigravityWorkspaceConfig: false };

describe("the agent CLIs a session may start on", () => {
  it("refuses Antigravity until it is turned on", () => {
    for (const settings of [off, undefined])
      expect(() => hardenProviderGate("antigravity", settings)).toThrow(
        expect.objectContaining({
          status: 409,
          code: "provider_off",
          message: HARDEN_ANTIGRAVITY_OFF,
        }),
      );
    expect(() => hardenProviderGate("antigravity", { ...off, antigravity: true })).not.toThrow();
  });

  it("leaves every other provider alone", () => {
    for (const provider of ["claude", "codex", "opencode", "cursor", "fake", "gemini"])
      expect(() => hardenProviderGate(provider, off)).not.toThrow();
  });

  it("sends the allowance of a repository's agent config only when given", () => {
    expect(hardenSessionOptions(undefined)).toEqual({});
    expect(hardenSessionOptions(off)).toEqual({});
    expect(hardenSessionOptions({ ...off, antigravityWorkspaceConfig: true })).toEqual({
      hardenWorkspaceConfig: true,
    });
  });
});
