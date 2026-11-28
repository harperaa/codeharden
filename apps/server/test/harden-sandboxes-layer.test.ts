import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { HARDEN_SANDBOX_BACKEND_IDS } from "@codeden/contracts";
import { describe, expect, it } from "vitest";
import { asBackendStatus, CloudExecutionBackend, sizeFor } from "../src/harden/sandboxes/backend";
import { DEFAULT_FAKE_CAPABILITIES, FakeSandboxDriver } from "../src/harden/sandboxes/drivers/fake";
import { loadCloudBackends } from "../src/harden/sandboxes/registry";

/** Cloud sandboxes phase C1 (#64): the registry's gate and the neutral layer's own rules. */

/** All of the fork's server code (`apps/server/src/harden/**`). */
const HARDEN = fileURLToPath(new URL("../src/harden/", import.meta.url));

function sources(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    return statSync(path).isDirectory() ? sources(path) : path.endsWith(".ts") ? [path] : [];
  });
}

describe("the cloud backend registry", () => {
  // That the fake driver's module isn't imported without the Fake provider is in
  // harden-sandboxes-gate.test.ts, which never imports it itself.
  it("offers nothing, and says so, when the fake driver fails to load", async () => {
    const logs: string[] = [];
    const backends = await loadCloudBackends({
      fake: true,
      home: "/nowhere",
      log: (message) => logs.push(message),
      loadFake: async () => {
        throw new Error("missing");
      },
    });
    expect(backends.size).toBe(0);
    expect(logs.join("\n")).toContain("the fake backend couldn't be loaded: missing");
  });
});

describe("the neutral layer", () => {
  it("names no cloud backend id anywhere in the fork's server code outside drivers/", () => {
    const named = (text: string, id: string) =>
      text.includes(`"${id}"`) || text.includes(`'${id}'`) || text.includes(`\`${id}\``);
    const found: string[] = [];
    const inDrivers: string[] = [];
    for (const file of sources(HARDEN)) {
      const path = relative(HARDEN, file).split(sep).join("/");
      const text = readFileSync(file, "utf8");
      for (const id of HARDEN_SANDBOX_BACKEND_IDS) {
        if (!named(text, id)) continue;
        if (path.split("/").includes("drivers")) inDrivers.push(`${path}: ${id}`);
        else found.push(`${path}: ${id}`);
      }
    }
    expect(found).toEqual([]);
    // The scan finds an id where one is: the fake driver names its own.
    expect(inDrivers).toContain("sandboxes/drivers/fake-cloud.ts: fake-sandbox");
  });

  it("starts the runner with the built-in adapters except under the Fake provider", () => {
    const driver = new FakeSandboxDriver("/root");
    const backend = new CloudExecutionBackend(driver, { fake: false });
    expect(backend.runnerCommand("ch-1", false)).toEqual([
      "codeden-runner",
      "--home",
      "/root/ch-1",
      "--backend",
      "fake-sandbox",
    ]);
    expect(backend.runnerCommand("ch-1", true).slice(-2)).toEqual(["--fake", "--no-builtin"]);
  });

  it("picks the smallest size that fits, else the largest", () => {
    const { sizes } = DEFAULT_FAKE_CAPABILITIES;
    expect(sizeFor(sizes, 2, 4096).id).toBe("small");
    expect(sizeFor(sizes, 4, 4096).id).toBe("large");
    expect(sizeFor(sizes, 64, 4096).id).toBe("large");
  });

  it("reports a code upstream doesn't know as detect_failed, with the reason", () => {
    const status = asBackendStatus({
      backend: "fake-sandbox",
      available: false,
      code: "signed_out",
      version: null,
      reason: "The token was refused",
      fix: "Set a new token",
    });
    expect(status).toMatchObject({ code: "detect_failed", reason: "The token was refused" });
  });
});
