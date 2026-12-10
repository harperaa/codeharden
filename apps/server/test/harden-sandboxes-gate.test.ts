import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { type RunningServer, startServer } from "../src";
import { loadCloudBackends } from "../src/harden/sandboxes/registry";
import { removeTree } from "./support/remove-tree";

/**
 * Cloud sandboxes phase C1 (#64): the fake driver's module is imported only when the server has
 * the Fake provider on. Nothing in this file imports it: the mock's factory runs exactly when
 * something does, so `imports` counts the module's real loads.
 */

const imports = vi.hoisted(() => ({ count: 0 }));
vi.mock("../src/harden/sandboxes/drivers/fake", () => {
  imports.count++;
  class FakeSandboxDriver {
    readonly id = "fake-sandbox";
    capabilities = () => ({ stdioLink: true, sizes: [] });
    test = async () => ({
      backend: "fake-sandbox",
      available: true,
      code: "ok",
      version: null,
      reason: null,
      fix: null,
    });
  }
  return { FakeSandboxDriver };
});

const TOKEN = "d".repeat(64);
let base: string;
let server: RunningServer | undefined;

beforeEach(() => {
  base = mkdtempSync(join(tmpdir(), "codeharden-gate-"));
});

afterEach(async () => {
  await server?.close();
  server = undefined;
  await removeTree(base);
});

describe("the fake driver's module", () => {
  it("isn't imported by a server without the Fake provider, and is with it", async () => {
    server = await startServer({
      port: 0,
      dataDir: mkdtempSync(join(base, "off-")),
      token: TOKEN,
      runner: false,
      enableFakeProvider: false,
      secrets: "memory",
      checkSetupOnStart: false,
      github: { sync: false },
      exec: async () => ({
        code: null,
        stdout: "",
        stderr: "",
        notFound: true,
        timedOut: false,
        path: null,
      }),
    });
    const statuses = await server.services.sandboxes.statuses();
    // Vercel (C7) is there, off until a person turns it on; the scripted backend isn't.
    expect(statuses.map((s) => s.backend)).toEqual(["local", "docker", "vercel-sandbox"]);
    expect(statuses.find((s) => s.backend === "vercel-sandbox")?.available).toBe(false);
    await loadCloudBackends({ fake: false, home: base });
    expect(imports.count).toBe(0);

    const on = await loadCloudBackends({ fake: true, home: base });
    expect(imports.count).toBe(1);
    expect([...on.keys()]).toEqual(["fake-sandbox"]);
  });
});
