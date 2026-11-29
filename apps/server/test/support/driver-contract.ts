import { CloudSandboxSummary } from "@codeden/contracts";
import { describe, expect, it } from "vitest";
import { type CloudExecutionBackend, SANDBOX_LABELS } from "../../src/harden/sandboxes/backend";

/**
 * The contract every cloud sandbox driver must pass (review M6), run against a driver through
 * the generic `CloudExecutionBackend`. A driver's own `list` may be careless; what the generic
 * layer lists as this install's must not be. Each driver's test calls `driverContract` with a
 * setup that makes sandboxes the way its provider does, labelled as given.
 */
export interface DriverContractSetup {
  /** The backend over the driver, made with `installId`. */
  backend: CloudExecutionBackend;
  installId: string;
  /** Make a sandbox with these labels (no runner needed); its name. */
  make(labels: Record<string, string>): Promise<string>;
  /** A credential value the driver was given: it must never show in what it returns. */
  secret: string;
  /** Make the driver's own `list` return every sandbox, other installs' too (when it can). */
  careless?(on: boolean): void;
  cleanup(): Promise<void>;
}

export function driverContract(label: string, setup: () => Promise<DriverContractSetup>) {
  describe(`the driver contract: ${label}`, () => {
    it("lists as this install's only sandboxes labelled with its install id", async () => {
      const s = await setup();
      try {
        const own = await s.make({ [SANDBOX_LABELS.install]: s.installId });
        const other = await s.make({ [SANDBOX_LABELS.install]: "another-install" });
        const bare = await s.make({});
        s.careless?.(true);
        const names = (await s.backend.listOwn()).map((x) => x.name);
        expect(names).toEqual([own]);
        expect(names).not.toContain(other);
        expect(names).not.toContain(bare);
        // Upstream's `list` goes through the same filter.
        expect((await s.backend.list()).map((x) => x.container)).toEqual([own]);
      } finally {
        await s.cleanup();
      }
    });

    it("returns summaries that parse, carry the install label and never a credential", async () => {
      const s = await setup();
      try {
        const name = await s.make({ [SANDBOX_LABELS.install]: s.installId });
        const summary = await s.backend.driver.get(name);
        expect(summary).not.toBeNull();
        expect(CloudSandboxSummary.parse(summary)).toEqual(summary);
        expect(summary?.installId).toBe(s.installId);
        const listed = await s.backend.listOwn();
        expect(JSON.stringify([summary, listed])).not.toContain(s.secret);
      } finally {
        await s.cleanup();
      }
    });

    it("answers null for a sandbox that doesn't exist, and removing one that's gone is no error", async () => {
      const s = await setup();
      try {
        expect(await s.backend.driver.get("no-such-sandbox")).toBeNull();
        await expect(s.backend.driver.remove("no-such-sandbox")).resolves.toBeUndefined();
      } finally {
        await s.cleanup();
      }
    });

    it("keeps a stopped sandbox: it is listed stopped, and resumes", async () => {
      const s = await setup();
      try {
        const name = await s.make({ [SANDBOX_LABELS.install]: s.installId });
        await s.backend.driver.stop(name);
        expect((await s.backend.driver.get(name))?.state).toBe("stopped");
        expect((await s.backend.listOwn()).find((x) => x.name === name)?.state).toBe("stopped");
        await s.backend.driver.resume(name);
        expect((await s.backend.driver.get(name))?.state).toBe("running");
      } finally {
        await s.cleanup();
      }
    });
  });
}
