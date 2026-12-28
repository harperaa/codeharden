import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { RunnerCommandResults } from "@codeden/contracts";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { readHardenStats, type StatsRoots } from "../src/harden/stats";

/** Cloud sandboxes phase C4: `harden.stats` reads the runner's cgroup and `/proc`, nothing else. */

let dir: string;
const at = new Date("2026-11-28T10:00:00.000Z");

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "harden-stats-"));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

function roots(platform: NodeJS.Platform): StatsRoots {
  const cgroup = join(dir, "cgroup");
  const proc = join(dir, "proc");
  mkdirSync(cgroup, { recursive: true });
  mkdirSync(proc, { recursive: true });
  return { cgroup, proc, platform, now: () => at };
}

describe("harden.stats", () => {
  it("reads cgroup v2 CPU, its limit, memory, the home's disk and the load", async () => {
    const r = roots("linux");
    writeFileSync(join(r.cgroup, "cpu.stat"), "usage_usec 1234567\nuser_usec 1000000\n");
    writeFileSync(join(r.cgroup, "cpu.max"), "200000 100000\n");
    writeFileSync(join(r.cgroup, "memory.current"), "536870912\n");
    writeFileSync(join(r.cgroup, "memory.max"), "1073741824\n");
    writeFileSync(join(r.proc, "loadavg"), "0.42 0.30 0.10 1/123 456\n");
    const stats = await readHardenStats(dir, r);
    expect(RunnerCommandResults["harden.stats"].parse(stats)).toEqual(stats);
    expect(stats).toMatchObject({
      available: true,
      reason: null,
      cpuUsageUsec: 1_234_567,
      cpuLimit: 2,
      memoryBytes: 536_870_912,
      memoryLimitBytes: 1_073_741_824,
      load1: 0.42,
      at: at.toISOString(),
    });
    expect(stats.diskTotalBytes).toBeGreaterThan(0);
    expect(stats.diskUsedBytes).not.toBeNull();
  });

  it("says what it couldn't read instead of guessing", async () => {
    const r = roots("linux");
    writeFileSync(join(r.cgroup, "cpu.max"), "max 100000\n");
    const stats = await readHardenStats(dir, r);
    expect(stats.cpuUsageUsec).toBeNull();
    expect(stats.cpuLimit).toBeNull();
    expect(stats.memoryBytes).toBeNull();
    expect(stats.reason).toBe("CPU, memory aren't readable here");
    expect(stats.available).toBe(true);
  });

  it("is not available off Linux", async () => {
    const stats = await readHardenStats(dir, roots("darwin"));
    expect(stats).toMatchObject({
      available: false,
      reason: "Live figures are read on Linux only",
      cpuUsageUsec: null,
      memoryBytes: null,
      diskUsedBytes: null,
    });
  });
});
