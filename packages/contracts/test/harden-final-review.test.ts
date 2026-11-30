import { describe, expect, it } from "vitest";
import {
  HARDEN_PROXY_KEYS,
  HARDEN_PUSH_WINDOW_MAX_MS,
  HARDEN_PUSH_WINDOW_MIN_MS,
  HARDEN_PUSH_WINDOW_UNKNOWN_MS,
  HARDEN_SWAP_PENDING,
  HardenGitPushCommand,
  HardenKeyDeliveryView,
  HardenRefChange,
  HardenRepoProtection,
  HardenSandboxRunnerCommandResults,
  HardenSignInFile,
  hardenOtherRefsLine,
  hardenPushWindowMs,
} from "../src/index";

/** The final review's C8 contracts: the push window, its refs, the protection line, the swap. */

describe("the push window (I-A)", () => {
  it("is sized to the push, between its floor and its cap", () => {
    expect(hardenPushWindowMs(0)).toBe(HARDEN_PUSH_WINDOW_MIN_MS);
    expect(hardenPushWindowMs(512 * 1024)).toBe(HARDEN_PUSH_WINDOW_MIN_MS + 1000);
    expect(hardenPushWindowMs(10 * 1024 * 1024)).toBe(40_000);
    expect(hardenPushWindowMs(10 * 1024 ** 3)).toBe(HARDEN_PUSH_WINDOW_MAX_MS);
    expect(hardenPushWindowMs(null)).toBe(HARDEN_PUSH_WINDOW_UNKNOWN_MS);
    expect(hardenPushWindowMs(Number.NaN)).toBe(HARDEN_PUSH_WINDOW_UNKNOWN_MS);
  });

  it("the push carries its cap within bounds, and the inspect its size", () => {
    const push = {
      name: "harden.git.push" as const,
      cwd: "/w",
      url: "https://github.com/a/b.git",
      branch: "codeden/x",
      timeoutMs: 40_000,
    };
    expect(HardenGitPushCommand.parse(push)).toEqual(push);
    expect(HardenGitPushCommand.safeParse({ ...push, timeoutMs: 400_000 }).success).toBe(false);
    expect(HardenGitPushCommand.safeParse({ ...push, timeoutMs: 10 }).success).toBe(false);
    const inspect = HardenSandboxRunnerCommandResults["harden.git.inspect"];
    const answer = { config: [], hooks: [], truncated: false, pushBytes: 1234 };
    expect(inspect.parse(answer)).toEqual(answer);
    // A runner from before answers without a size.
    expect(inspect.parse({ config: [], hooks: [], truncated: false })).toEqual({
      config: [],
      hooks: [],
      truncated: false,
    });
  });

  it("a changed ref round-trips, a created and a deleted one too", () => {
    for (const change of [
      { ref: "refs/heads/main", before: "a".repeat(40), after: "b".repeat(40) },
      { ref: "refs/tags/v1", before: null, after: "c".repeat(40) },
      { ref: "refs/heads/x", before: "d".repeat(40), after: null },
    ]) {
      expect(HardenRefChange.parse(JSON.parse(JSON.stringify(change)))).toEqual(change);
    }
  });
});

describe("the protection's line about other branches and tags (I-A)", () => {
  const base = {
    projectId: "p1",
    repo: "acme/app",
    defaultBranch: "main",
    protected: true,
    signaturesRequired: false,
    checkedAt: "2026-11-29T10:00:00.000Z",
    error: null,
  };

  it("a reading from before has none; one with rulesets says what they cover", () => {
    expect(HardenRepoProtection.parse(base).otherRefs).toBeUndefined();
    const read = { ...base, otherRefs: { branches: true, tags: false } };
    expect(HardenRepoProtection.parse(JSON.parse(JSON.stringify(read)))).toEqual(read);
    expect(hardenOtherRefsLine(read.otherRefs)).toMatch(
      /^Other branches: protected by a ruleset\. Tags: not protected by a ruleset\./,
    );
    expect(hardenOtherRefsLine(null)).toMatch(/Other branches: not known\. Tags: not known\./);
    expect(hardenOtherRefsLine(null)).toContain("any branch or tag of this repository");
  });
});

describe("the swap at the proxy (minor 3)", () => {
  it("says only what the live check saw, and waits for a real turn where it saw no swap", () => {
    // By the header each API takes the key in (Anthropic's `x-api-key`, OpenAI's `authorization`).
    const anthropic = HARDEN_PROXY_KEYS.filter((k) => k.header === "x-api-key");
    expect(anthropic.length).toBeGreaterThan(0);
    for (const key of anthropic) {
      expect(key.swapSeen).toBe(false);
      expect(key.note).toContain(HARDEN_SWAP_PENDING);
      expect(key.note).not.toMatch(/through the rule/);
    }
    const openai = HARDEN_PROXY_KEYS.filter((k) => k.header === "authorization");
    expect(openai.length).toBeGreaterThan(0);
    for (const key of openai) expect(key.swapSeen).toBe(true);
  });

  it("the view and the sign-in file carry when a real turn showed it; older ones read without", () => {
    const view = {
      mode: "proxy" as const,
      proxy: "available" as const,
      reason: null,
      note: null,
      backends: ["Vercel Sandbox"],
      swapSeenAt: "2026-11-29T10:00:00.000Z",
    };
    expect(HardenKeyDeliveryView.parse(JSON.parse(JSON.stringify(view)))).toEqual(view);
    const { swapSeenAt: _s, ...older } = view;
    expect(HardenKeyDeliveryView.parse(older).swapSeenAt ?? null).toBeNull();
    const file = HardenSignInFile.parse({ providers: { claude: { use: "api-key" } } });
    expect(file.providers.claude?.swapSeenAt).toEqual({});
  });
});
