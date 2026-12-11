import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Project } from "@codeden/contracts";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { keyDeliveryView, noteSwapSeen } from "../src/harden/sandboxes/injection/keys";
import { RepoProtectionReader, refsGuarded } from "../src/harden/sandboxes/protection";
import { ProviderSignIn } from "../src/harden/sandboxes/sign-in/credentials";
import { HardenSignInStore } from "../src/harden/sandboxes/sign-in/store";
import { MemorySecretStore } from "../src/services/secrets";

/**
 * The final review's minor 3 (the swap at the proxy said only as far as it was seen, and shown
 * once a real turn confirms it) and I-A's protection line (rulesets on other branches and tags).
 */

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "harden-final-proxy-"));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

describe("minor 3: the swap at the proxy", () => {
  const signInWith = async (provider: string, option: string) => {
    const signIn = new ProviderSignIn({
      secrets: new MemorySecretStore(),
      store: new HardenSignInStore(dir),
      now: () => 0,
    });
    await signIn.set(provider, option, "sk-ant-FAKE-final-key-NOT-REAL");
    signIn.setDelivery(provider, "proxy");
    return signIn;
  };

  it("a real turn's answer after the rule was laid records the swap once, and the page shows it", async () => {
    const signIn = await signInWith("claude", "api-key");
    const notes: string[] = [];
    const base = {
      signIn,
      provider: "claude",
      laidAt: 1_000,
      now: 5_000,
      note: (m: string) => notes.push(m),
    };
    // No answer yet, or one from before the rule: nothing is claimed.
    expect(noteSwapSeen({ ...base, answeredAt: null })).toBe(false);
    expect(noteSwapSeen({ ...base, answeredAt: 500 })).toBe(false);
    expect(keyDeliveryView(signIn, "claude", ["Vercel Sandbox"]).swapSeenAt).toBeNull();
    expect(keyDeliveryView(signIn, "claude", ["Vercel Sandbox"]).note).toMatch(
      /go through the proxy, not that the key is swapped in/,
    );
    expect(noteSwapSeen({ ...base, answeredAt: 2_000 })).toBe(true);
    expect(notes).toHaveLength(1);
    // The runner's report is a sign, never said as proof (final review of the fixes, minor 6).
    expect(notes[0]).toMatch(/A turn got an answer after your .* was laid at the provider's proxy/);
    expect(notes[0]).toMatch(/what the sandbox's runner reported: .* not proof/);
    expect(notes[0]).not.toMatch(/worked|swapped it for the key/);
    expect(keyDeliveryView(signIn, "claude", ["Vercel Sandbox"]).swapSeenAt).toBe(
      new Date(5_000).toISOString(),
    );
    // Once per stored key; a new key starts over.
    expect(noteSwapSeen({ ...base, answeredAt: 3_000 })).toBe(false);
    await signIn.set("claude", "api-key", "sk-ant-FAKE-final-key-2-NOT-REAL");
    expect(keyDeliveryView(signIn, "claude", ["Vercel Sandbox"]).swapSeenAt).toBeNull();
  });

  it("a key whose swap the live check saw already isn't noted again", async () => {
    const signIn = await signInWith("codex", "api-key");
    const notes: string[] = [];
    expect(
      noteSwapSeen({
        signIn,
        provider: "codex",
        laidAt: 1,
        answeredAt: 2,
        now: 3,
        note: (m) => notes.push(m),
      }),
    ).toBe(false);
    expect(notes).toEqual([]);
  });
});

describe("I-A: the protection line about other branches and tags", () => {
  const project = {
    id: "p1",
    kind: "github",
    github: { owner: "acme", repo: "app", defaultBranch: "main" },
  } as unknown as Project;

  it("reads the rulesets: covered branches, uncovered tags, and unknown when they can't be read", async () => {
    let sets: Awaited<ReturnType<NonNullable<Parameters<typeof refsGuarded>[0]>["slice"]>> | null =
      [
        { target: "branch", coversAll: true, rules: ["non_fast_forward", "deletion"] },
        { target: "tag", coversAll: false, rules: ["creation"] },
      ];
    const reader = new RepoProtectionReader({
      api: () => ({
        defaultBranch: async () => "main",
        branchProtected: async () => true,
        branchRules: async () => ["pull_request"],
        classicSignatures: async () => false,
        rulesets: async () => sets,
      }),
      now: () => 0,
    });
    expect((await reader.read(project))?.otherRefs).toEqual({ branches: true, tags: false });
    sets = null;
    expect((await reader.read(project, { refresh: true }))?.otherRefs).toEqual({
      branches: null,
      tags: null,
    });
  });

  it("a ruleset that covers every tag but only requires a check doesn't count", () => {
    expect(
      refsGuarded([{ target: "tag", coversAll: true, rules: ["required_status_checks"] }], "tag"),
    ).toBe(false);
    expect(refsGuarded([{ target: "tag", coversAll: true, rules: ["update"] }], "tag")).toBe(true);
    expect(refsGuarded(null, "branch")).toBeNull();
  });
});
