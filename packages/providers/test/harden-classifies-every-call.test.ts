import { describe, expect, it } from "vitest";
import { providerInfo } from "../src/adapter";
import { ClaudeAdapter } from "../src/claude/adapter";
import { CodexAdapter } from "../src/codex/adapter";
import { CursorAdapter } from "../src/cursor/adapter";
import { FakeProvider } from "../src/fake/adapter";
import { OpenCodeAdapter } from "../src/opencode/adapter";
import { hasAdapter, optionalAdapters } from "./support/optional-adapters";

/**
 * `capabilities.hardenClassifiesEveryCall` (`docs/codeharden-prod-preview.md`, "How it stays
 * apart"): a prod preview runs only providers whose every tool call is put to the approval
 * classifier first, at every permission level. Claude's adapter puts every call to it in a
 * PreToolUse hook; the Fake provider runs nothing on the computer. Codex runs what its own
 * sandbox allows (reads anywhere) without asking, and the others leave some calls (reads, say)
 * to the agent's own rules, so they don't declare it. The runner reports it (`providerInfo`).
 */
describe("which providers declare that every call goes through the approval check", () => {
  it("is Claude's adapter and the Fake provider only", async () => {
    const declared = (adapter: Parameters<typeof providerInfo>[0]) =>
      providerInfo(adapter).capabilities.hardenClassifiesEveryCall;
    expect(declared(new ClaudeAdapter())).toBe(true);
    expect(declared(new FakeProvider())).toBe(true);
    // The Gemini CLI (until upstream 0.8) or the Antigravity CLI (from 0.8), whichever is here.
    const optional = await optionalAdapters();
    expect(optional.length).toBeGreaterThan(0);
    if (hasAdapter("antigravity")) {
      expect(optional.map((a) => a.id)).toContain("antigravity");
    }
    for (const adapter of [
      new CodexAdapter(),
      new OpenCodeAdapter(),
      new CursorAdapter(),
      ...optional,
    ]) {
      expect(declared(adapter), adapter.id).not.toBe(true);
    }
  });

  it("leaves the adapters' own capability objects as they were", () => {
    expect(new ClaudeAdapter().capabilities()).not.toHaveProperty("hardenClassifiesEveryCall");
    expect(new FakeProvider().capabilities()).not.toHaveProperty("hardenClassifiesEveryCall");
  });
});
