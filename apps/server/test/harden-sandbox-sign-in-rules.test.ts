import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { RunnerRecord } from "@codeden/contracts";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { SANDBOX_LABELS } from "../src/harden/sandboxes/backend";
import { type ProtectionApi, RepoProtectionReader } from "../src/harden/sandboxes/protection";
import { hardenRunnerHooks } from "../src/harden/sandboxes/runner-hooks";
import { ProviderSignIn } from "../src/harden/sandboxes/sign-in/credentials";
import {
  CredentialDelivery,
  installScriptsAllowed,
} from "../src/harden/sandboxes/sign-in/delivery";
import { HardenSignInStore } from "../src/harden/sandboxes/sign-in/store";
import { MemorySecretStore } from "../src/services/secrets";
import { createLifecycleEnv } from "./support/harden-lifecycle-env";

/**
 * The rules of provider sign-in for sandboxes (cloud sandboxes phase C6): Claude Code's default
 * (the owner's decision: the subscription token when one is stored, else the API key, unless the
 * person chose one), who may be sent a credential at all, the install-scripts default, and the
 * default branch's protection read once per project. Obviously fake values only.
 */

const TOKEN = "sk-ant-oat01-FAKE-C6-SUBSCRIPTION-TOKEN-NOT-REAL";
const API_KEY = "sk-ant-api03-FAKE-C6-API-KEY-NOT-REAL";

let dir: string;
let secrets: MemorySecretStore;
let signIn: ProviderSignIn;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "codeharden-sign-in-"));
  secrets = new MemorySecretStore();
  signIn = new ProviderSignIn({
    secrets,
    store: new HardenSignInStore(dir),
    now: () => Date.parse("2026-11-28T10:00:00Z"),
  });
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

describe("Claude Code's default in sandboxes", () => {
  it("uses the subscription token when one is stored", async () => {
    await signIn.set("claude", "subscription-token", TOKEN);
    expect(signIn.choice("claude").option?.id).toBe("subscription-token");
    expect(await signIn.envFor("claude")).toEqual({ CLAUDE_CODE_OAUTH_TOKEN: TOKEN });
  });

  it("uses the API key when that is all there is", async () => {
    await signIn.set("claude", "api-key", API_KEY);
    expect(await signIn.envFor("claude")).toEqual({ ANTHROPIC_API_KEY: API_KEY });
  });

  it("with both, uses the token unless the person chose the key", async () => {
    await signIn.set("claude", "api-key", API_KEY);
    await signIn.set("claude", "subscription-token", TOKEN);
    expect(await signIn.envFor("claude")).toEqual({ CLAUDE_CODE_OAUTH_TOKEN: TOKEN });
    signIn.setUse("claude", "api-key");
    expect(await signIn.envFor("claude")).toEqual({ ANTHROPIC_API_KEY: API_KEY });
    signIn.setUse("claude", "default");
    expect(await signIn.envFor("claude")).toEqual({ CLAUDE_CODE_OAUTH_TOKEN: TOKEN });
  });

  it("with neither, can't run in a sandbox, and says why", async () => {
    expect(signIn.refusal("claude")).toBe("Claude Code has no sign-in for sandboxes yet");
    expect(await signIn.envFor("claude")).toBeNull();
    // A chosen one that isn't stored isn't swapped for the other.
    await signIn.set("claude", "subscription-token", TOKEN);
    signIn.setUse("claude", "api-key");
    expect(signIn.refusal("claude")).toBe(
      "Claude Code is set to use only: Anthropic API key, in sandboxes, and none is stored",
    );
    expect(await signIn.envFor("claude")).toBeNull();
  });

  it("shows the token's age and reminds a month before it expires; values never", async () => {
    await signIn.set("claude", "subscription-token", TOKEN);
    const later = new ProviderSignIn({
      secrets,
      store: new HardenSignInStore(dir),
      now: () => Date.parse("2027-11-10T10:00:00Z"),
    });
    const [claude] = (
      await later.view(
        () => [],
        () => null,
        { fake: false },
      )
    ).filter((p) => p.provider === "claude");
    const token = claude?.options.find((o) => o.id === "subscription-token");
    expect(token).toMatchObject({
      set: true,
      storedAt: "2026-11-28T10:00:00.000Z",
      expiresAt: "2027-11-28T10:00:00.000Z",
      expiringSoon: true,
      makeCommand: "claude setup-token",
    });
    expect(JSON.stringify(claude)).not.toContain(TOKEN);
  });
});

describe("Codex and the others", () => {
  it("Codex uses an API key, as both variables it reads; a provider needing nothing always can", async () => {
    await signIn.set("codex", "api-key", API_KEY);
    expect(await signIn.envFor("codex")).toEqual({
      CODEX_API_KEY: API_KEY,
      OPENAI_API_KEY: API_KEY,
    });
    expect(
      signIn.refusal("fake", {
        displayName: "Fake",
        capabilities: { credentialFree: true } as never,
      }),
    ).toBeNull();
    expect(
      signIn.refusal("unknown-cli", { displayName: "Unknown", capabilities: {} as never }),
    ).toBe("Unknown can't sign in inside a sandbox");
  });
});

describe("a credential saved with spaces or line breaks inside", () => {
  const LONG = `sk-ant-oat01-${"FAKE-wrapped-token-NOT-REAL_".repeat(4)}`.slice(0, 108);

  it("is stored joined, as the page tidies a paste, and logged without it", async () => {
    const lines: string[] = [];
    const logged = new ProviderSignIn({
      secrets,
      store: new HardenSignInStore(dir),
      now: () => Date.parse("2026-11-28T10:00:00Z"),
      log: (line) => lines.push(line),
    });
    await logged.set("claude", "subscription-token", `${LONG.slice(0, 80)}\r\n  ${LONG.slice(80)}`);
    expect(await logged.envFor("claude")).toEqual({ CLAUDE_CODE_OAUTH_TOKEN: LONG });
    await logged.set("codex", "api-key", "fake-codex\nkey 1");
    expect(await logged.envFor("codex")).toMatchObject({ CODEX_API_KEY: "fake-codexkey1" });
    expect(lines.join("\n")).not.toContain(LONG.slice(20, 60));
    expect(lines.join("\n")).not.toContain("fake-codex");
    // The keyed Fake takes any text as it is.
    await logged.set("fake-keyed", "api-key", "any value");
    expect(await logged.envFor("fake-keyed")).toEqual({ FAKE_KEYED_API_KEY: "any value" });
  });
});

describe("install scripts in a sandbox", () => {
  it("are on for a person's session, off for factory and automation ones, and the project's switch wins", () => {
    expect(installScriptsAllowed({ startedBy: { kind: "user" } }, null)).toBe(true);
    expect(installScriptsAllowed({ startedBy: { kind: "automation", id: "a" } }, null)).toBe(false);
    expect(installScriptsAllowed({ startedBy: { kind: "pm", id: "factory" } }, null)).toBe(false);
    expect(installScriptsAllowed({ startedBy: { kind: "user" } }, "off")).toBe(false);
    expect(installScriptsAllowed({ startedBy: { kind: "automation" } }, "on")).toBe(true);
  });
});

describe("who may be sent a credential", () => {
  it("never the home runner, a runner that isn't a sandbox, or one its backend doesn't list as this install's", async () => {
    const home = { id: "home", backend: "local", home: true } as RunnerRecord;
    expect(hardenRunnerHooks({}, home)).toBeUndefined();

    const env = await createLifecycleEnv();
    try {
      const delivery = new CredentialDelivery({
        sandboxes: env.sandboxes,
        session: (id) => env.server.services.sessionRepo.find(id)?.session,
        project: (id) => env.server.services.projects.get(id),
      });
      const id = await env.started();
      const other = await env.started();
      const record = env.server.runners
        .list()
        .find((r) => r.sessionId === id && r.state !== "deleted") as RunnerRecord;
      // The session's own sandbox, as the server recorded it: yes.
      expect((await delivery.target(record))?.session.id).toBe(id);
      // Not the server's record of it (another session's, another sandbox, no session, a
      // backend it can't drive, a home): no.
      expect(await delivery.target({ ...record, sessionId: other })).toBeNull();
      expect(await delivery.target({ ...record, sandboxRef: "someone-elses-box" })).toBeNull();
      expect(await delivery.target({ ...record, sessionId: null })).toBeNull();
      expect(await delivery.target({ ...record, backend: "local" })).toBeNull();
      expect(await delivery.target({ ...record, home: true })).toBeNull();
      expect(await delivery.target({ ...record, id: "rn-unknown" })).toBeNull();
      // A sandbox its backend lists as another install's is never this one's.
      const box = env.boxOf(id);
      box.spec.labels[SANDBOX_LABELS.install] = "another-install";
      expect(await delivery.target(record)).toBeNull();
    } finally {
      await env.close();
    }
  });
});

describe("the default branch's protection", () => {
  const api = (over: Partial<ProtectionApi> = {}): ProtectionApi => ({
    defaultBranch: async () => "main",
    branchProtected: async () => false,
    branchRules: async () => [],
    classicSignatures: async () => null,
    ...over,
  });
  const project = {
    id: "p-1",
    kind: "github",
    github: { owner: "acme", repo: "widgets", remoteUrl: "x", defaultBranch: "main" },
  } as never;

  it("flags an unprotected default branch, once per project until asked again", async () => {
    let reads = 0;
    const reader = new RepoProtectionReader({
      api: () =>
        api({
          defaultBranch: async () => {
            reads++;
            return "trunk";
          },
        }),
      now: () => 0,
    });
    expect(await reader.read(project)).toMatchObject({
      defaultBranch: "trunk",
      protected: false,
      signaturesRequired: false,
      error: null,
    });
    await reader.read(project);
    expect(reads).toBe(1);
    await reader.read(project, { refresh: true });
    expect(reads).toBe(2);
    expect(reader.githubDefault("p-1")).toBe("trunk");
  });

  it("reads a ruleset that guards it and one that requires signed commits", async () => {
    const reader = new RepoProtectionReader({
      api: () => api({ branchRules: async () => ["pull_request", "required_signatures"] }),
      now: () => 0,
    });
    expect(await reader.read(project)).toMatchObject({ protected: true, signaturesRequired: true });
  });

  it("says when it can't tell, and never fails the caller", async () => {
    const reader = new RepoProtectionReader({
      api: () =>
        api({
          branchProtected: async () => null,
          branchRules: async () => null,
        }),
      now: () => 0,
    });
    expect(await reader.read(project)).toMatchObject({ protected: null, signaturesRequired: null });
    const broken = new RepoProtectionReader({
      api: () => api({ defaultBranch: async () => Promise.reject(new Error("Bad credentials")) }),
      now: () => 0,
    });
    expect(await broken.read(project)).toMatchObject({ protected: null, error: "Bad credentials" });
  });
});
