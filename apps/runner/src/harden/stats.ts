import { readFile, statfs } from "node:fs/promises";
import { totalmem } from "node:os";
import type { RunnerStats } from "@codeden/contracts";

/**
 * `harden.stats` (CodeHarden, `docs/codeharden-cloud-sandboxes.md` §10.2): the runner's own CPU,
 * memory and disk, read from its cgroup (v2, else v1) and `/proc` when the server asks. It reads
 * nothing else and starts no process. Off Linux, or where a file can't be read, a figure is null
 * and `reason` says so: nothing is guessed. Registered by one line in `commands.ts`.
 */

/** Where the figures are read: the real roots, or a test's copies of them. */
export interface StatsRoots {
  /** The cgroup file system, `/sys/fs/cgroup`. */
  cgroup: string;
  /** `/proc`. */
  proc: string;
  platform: NodeJS.Platform;
  now: () => Date;
}

const REAL_ROOTS: StatsRoots = {
  cgroup: "/sys/fs/cgroup",
  proc: "/proc",
  platform: process.platform,
  now: () => new Date(),
};

async function text(path: string): Promise<string | null> {
  try {
    return (await readFile(path, "utf8")).trim();
  } catch {
    return null;
  }
}

/** A whole number from a cgroup file; null for `max`, nothing, or anything else. */
function int(value: string | null): number | null {
  if (value === null || !/^\d+$/.test(value)) return null;
  const n = Number(value);
  return Number.isSafeInteger(n) ? n : null;
}

/** CPU time used, from v2's `cpu.stat` (`usage_usec`) or v1's `cpuacct.usage` (nanoseconds). */
async function cpuUsage(root: string): Promise<number | null> {
  const stat = await text(`${root}/cpu.stat`);
  const usec = stat?.match(/^usage_usec (\d+)$/m)?.[1];
  if (usec) return int(usec);
  const ns = int(await text(`${root}/cpuacct/cpuacct.usage`));
  return ns === null ? null : Math.round(ns / 1000);
}

/** The CPU limit in CPUs, from v2's `cpu.max` (`<quota> <period>`); null when unlimited. */
async function cpuLimit(root: string): Promise<number | null> {
  const max = await text(`${root}/cpu.max`);
  const [quota, period] = max?.split(/\s+/) ?? [];
  const q = int(quota ?? null);
  const p = int(period ?? null);
  if (q === null || p === null || p === 0) return null;
  return Math.round((q / p) * 100) / 100;
}

async function memory(root: string): Promise<{ used: number | null; limit: number | null }> {
  const used =
    int(await text(`${root}/memory.current`)) ??
    int(await text(`${root}/memory/memory.usage_in_bytes`));
  const limit =
    int(await text(`${root}/memory.max`)) ??
    int(await text(`${root}/memory/memory.limit_in_bytes`));
  // v1 reports "no limit" as a huge number: the machine's memory is the real ceiling.
  const machine = totalmem();
  return { used, limit: limit !== null && limit > 0 && limit < machine ? limit : machine };
}

async function disk(home: string): Promise<{ used: number | null; total: number | null }> {
  try {
    const fs = await statfs(home);
    const total = fs.blocks * fs.bsize;
    const used = (fs.blocks - fs.bfree) * fs.bsize;
    return { used: Math.max(0, used), total: total > 0 ? total : null };
  } catch {
    return { used: null, total: null };
  }
}

async function load(proc: string): Promise<number | null> {
  const first = (await text(`${proc}/loadavg`))?.split(/\s+/)[0];
  const n = first === undefined ? Number.NaN : Number(first);
  return Number.isFinite(n) && n >= 0 ? n : null;
}

/** The runner's figures now. Never throws. */
export async function readHardenStats(
  home: string,
  roots: StatsRoots = REAL_ROOTS,
): Promise<RunnerStats> {
  const at = roots.now().toISOString();
  const none: RunnerStats = {
    available: false,
    reason: "Live figures are read on Linux only",
    cpuUsageUsec: null,
    cpuLimit: null,
    memoryBytes: null,
    memoryLimitBytes: null,
    diskUsedBytes: null,
    diskTotalBytes: null,
    load1: null,
    at,
  };
  if (roots.platform !== "linux") return none;
  const [cpu, limit, mem, space, load1] = await Promise.all([
    cpuUsage(roots.cgroup),
    cpuLimit(roots.cgroup),
    memory(roots.cgroup),
    disk(home),
    load(roots.proc),
  ]);
  const stats: RunnerStats = {
    available: false,
    reason: null,
    cpuUsageUsec: cpu,
    cpuLimit: limit,
    memoryBytes: mem.used,
    memoryLimitBytes: mem.limit,
    diskUsedBytes: space.used,
    diskTotalBytes: space.total,
    load1,
    at,
  };
  const missing = [
    cpu === null && "CPU",
    mem.used === null && "memory",
    space.used === null && "disk",
  ].filter(Boolean);
  stats.available = missing.length < 3;
  stats.reason =
    missing.length === 0
      ? null
      : `${missing.join(", ")} ${missing.length === 1 ? "isn't" : "aren't"} readable here`;
  return stats;
}
