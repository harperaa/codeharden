import { describe, expect, it } from "vitest";
import { CloudSandboxes, type CloudSandboxesDeps } from "../src/harden/sandboxes/cloud-sandboxes";
import type { CloudBackends } from "../src/harden/sandboxes/registry";

/**
 * The server's close waits for the cloud backends' lazy driver imports (`CloudSandboxes.loaded`),
 * so none is still loading once the server is gone (a test file's worker tearing down mid-import).
 */

function withBackends(backends: Promise<CloudBackends>): CloudSandboxes {
  return new CloudSandboxes({ backends } as unknown as CloudSandboxesDeps);
}

describe("CloudSandboxes.loaded", () => {
  it("resolves only after the backends finished loading", async () => {
    let finish: (b: CloudBackends) => void = () => undefined;
    const cloud = withBackends(new Promise<CloudBackends>((resolve) => (finish = resolve)));
    let done = false;
    const waiting = cloud.loaded().then(() => {
      done = true;
    });
    await Promise.resolve();
    expect(done).toBe(false);
    finish(new Map());
    await waiting;
    expect(done).toBe(true);
  });

  it("resolves when loading the backends failed", async () => {
    const cloud = withBackends(Promise.reject(new Error("no driver")));
    await expect(cloud.loaded()).resolves.toBeUndefined();
  });
});
