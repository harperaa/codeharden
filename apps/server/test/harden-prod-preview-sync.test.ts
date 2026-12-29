import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { setProjectAutomatic } from "../src/harden/prod-preview/instance";
import { createGithubEnv, type GithubEnv } from "./support/github-env";

/**
 * GitHub's poll loop inside a prod preview (`docs/codeharden-prod-preview.md`, "How it stays
 * apart"): a project isn't polled until a person turns its automatic work on in the preview.
 * The loop's tick is called directly, so no timer is waited on.
 */

const P = "p-gh";
let env: GithubEnv;
let home: string;

beforeEach(() => {
  env = createGithubEnv();
  home = mkdtempSync(join(tmpdir(), "prod-preview-sync-"));
});
afterEach(async () => {
  vi.unstubAllEnvs();
  await env.close();
  rmSync(home, { recursive: true, force: true });
});

type Loop = { tick(): void; running: Map<string, unknown> };

describe("GitHub's poll loop inside a prod preview", () => {
  it("doesn't poll a project until a person turns its automatic work on there", async () => {
    vi.stubEnv("CODEDEN_HARDEN_PREVIEW_ID", "0123456789ab");
    vi.stubEnv("CODEDEN_HARDEN_PREVIEW_HOME", home);
    const loop = env.service.sync as unknown as Loop;
    env.service.start();
    loop.tick();
    expect(loop.running.has(P)).toBe(false);
    expect(env.gh.requests).toHaveLength(0);
    setProjectAutomatic(P, true);
    loop.tick();
    expect(loop.running.has(P)).toBe(true);
    await vi.waitFor(() => expect(env.events.map((e) => e.type)).toContain("github.synced"));
  });

  it("polls as before outside a preview", async () => {
    const loop = env.service.sync as unknown as Loop;
    env.service.start();
    loop.tick();
    expect(loop.running.has(P)).toBe(true);
    await vi.waitFor(() => expect(env.events.map((e) => e.type)).toContain("github.synced"));
  });
});
