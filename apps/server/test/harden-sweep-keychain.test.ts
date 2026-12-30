import type { CloudSandboxSummary } from "@codeden/contracts";
import { describe, expect, it } from "vitest";
import type { CloudExecutionBackend } from "../src/harden/sandboxes/backend";
import { sweepOrphans } from "../src/harden/sandboxes/sweep";
import type { HardenSandboxService } from "../src/harden/sandboxes/wrapper";

/**
 * Issue #171: on a Linux machine with no Secret Service, reading a backend's sign-in from the
 * keychain throws "PermissionDenied". The orphan sweep runs on start, so a throw there ended the
 * server before it was ready. The sweep now skips that backend, logs why, and sweeps the others.
 */
describe("the orphan sweep and an unreadable keychain", () => {
  it("skips a backend whose sign-in can't be read and still sweeps the others", async () => {
    const orphan = {
      name: "orphan-1",
      state: "running",
      createdAt: new Date(0).toISOString(),
      projectId: "p1",
      sessionId: "gone",
    } as unknown as CloudSandboxSummary;
    const backend = (id: string, list: CloudSandboxSummary[]) =>
      ({ id, driver: { id }, listOwn: async () => list }) as unknown as CloudExecutionBackend;
    const sandboxes = {
      cloud: { all: async () => [backend("locked", [orphan]), backend("open", [orphan])] },
      config: {
        missing: async (driver: { id: string }) => {
          if (driver.id === "locked") {
            throw new Error("Couldn't access platform storage: PermissionDenied");
          }
          return [];
        },
      },
      records: () => [],
      capacity: { holding: () => false },
    } as unknown as HardenSandboxService;
    const stops: string[] = [];
    const logs: string[] = [];

    const swept = await sweepOrphans({
      sandboxes,
      session: () => undefined,
      now: () => Date.parse("2026-12-12T10:00:00Z"),
      stop: async (b, s) => {
        stops.push(`${b.id}/${s.name}`);
      },
      log: (m) => logs.push(m),
    });

    expect(swept).toEqual(["orphan-1"]);
    expect(stops).toEqual(["open/orphan-1"]);
    expect(
      logs.some((m) => m.includes("can't read locked's sign-in") && m.includes("Permission")),
    ).toBe(true);
  });
});
