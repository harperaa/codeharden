import { CloudSandboxSummary, type SandboxSize } from "@codeden/contracts";
import { describe, expect, it } from "vitest";
import { CloudExecutionBackend, SANDBOX_LABELS } from "../../src/harden/sandboxes/backend";
import type { CloudSandboxDriver } from "../../src/harden/sandboxes/driver";
import {
  type DriverCall,
  useHardenDeadlineTimer,
} from "../../src/harden/sandboxes/driver-deadline";
import { manualTimer } from "./manual-timer";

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
  /** Make the driver's next call of `method` never answer (when its test can script that). */
  hang?(method: "list" | "get" | "stop" | "extend"): void;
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

    it("estimates an hour for every size in every region it offers, and its default (F3)", async () => {
      const s = await setup();
      try {
        const { sizes, regions } = s.backend.driver.capabilities();
        for (const size of sizes) {
          for (const region of [null, ...regions.map((r) => r.id)]) {
            const usd = s.backend.driver.hourlyEstimateUsd(size, region);
            expect(usd, `${size.id} in ${region ?? "the default region"}`).toEqual(
              expect.any(Number),
            );
            expect(Number.isFinite(usd) && (usd as number) > 0).toBe(true);
            expect(s.backend.hourlyUpperUsd(size, region)).toEqual(expect.any(Number));
          }
        }
      } finally {
        await s.cleanup();
      }
    });

    it("settles every provider call through the generic layer by its deadline (F4)", async () => {
      const s = await setup();
      const timer = manualTimer();
      try {
        // Whatever the driver, the generic layer bounds each call: here every one never answers.
        const raw = s.backend.driver;
        const never = () => new Promise<never>(() => undefined);
        const hung: CloudSandboxDriver = {
          ...raw,
          capabilities: () => raw.capabilities(),
          runnerHome: (name) => raw.runnerHome(name),
          exec: (name, cmd) => raw.exec(name, cmd),
          hourlyEstimateUsd: (size, region) => raw.hourlyEstimateUsd(size, region),
          test: never,
          prepare: never,
          create: never,
          get: never,
          resume: never,
          stop: never,
          remove: never,
          list: never,
          start: never,
          extend: never,
          runs: never,
        };
        const backend = new CloudExecutionBackend(hung, {
          fake: true,
          installId: s.installId,
          timer,
        });
        const d = backend.driver;
        const size = raw.capabilities().sizes[0] as SandboxSize;
        const calls: [DriverCall, () => Promise<unknown>][] = [
          ["test", () => d.test()],
          ["prepare", () => d.prepare(() => undefined)],
          [
            "create",
            () =>
              d.create({
                recordId: "r",
                sessionId: "s",
                projectId: "p",
                image: "i",
                size,
                region: null,
                labels: {},
                fake: true,
              }),
          ],
          ["get", () => d.get("x")],
          ["resume", () => d.resume("x")],
          ["stop", () => d.stop("x")],
          ["remove", () => d.remove("x")],
          ["list", () => backend.listOwn()],
          ["start", () => d.start("x", ["true"])],
          ["extend", () => d.extend?.("x", 1) ?? Promise.reject(new Error("didn't answer extend"))],
          ["runs", () => d.runs?.("x") ?? Promise.reject(new Error("didn't answer runs"))],
        ];
        const settled = calls.map(([name, call]) =>
          call().then(
            () => `${name}: answered`,
            (e: Error) => `${name}: ${e.message}`,
          ),
        );
        await Promise.resolve();
        expect(timer.pending()).toBe(calls.length);
        timer.fire();
        const out = await Promise.all(settled);
        for (const [i, [name]] of calls.entries()) {
          expect(out[i]).toMatch(new RegExp(`^${name}: .*didn't answer ${name}`));
        }
        // The driver's own setup can hang a real call too: it fails the same way.
        if (s.hang) {
          useHardenDeadlineTimer(timer);
          s.hang("list");
          const listing = s.backend.listOwn().then(
            () => "answered",
            (e: Error) => e.message,
          );
          // The deadline is set as the call is made: firing it now is its time passing.
          expect(timer.pending()).toBe(1);
          timer.fire();
          expect(await listing).toMatch(/didn't answer list/);
        }
      } finally {
        useHardenDeadlineTimer(null);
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
