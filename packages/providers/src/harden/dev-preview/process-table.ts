import { spawnSync } from "node:child_process";
import { readdirSync, readFileSync } from "node:fs";
import { uptime } from "node:os";

/**
 * Which running processes belong to a preview (CodeHarden, `docs/dev-preview.md`).
 *
 * The rule for everything that ends a process here: a process is signalled only when it is
 * proven to be one the app started, or one such a process started. A process id alone proves
 * nothing, since the system hands ids out again. The proof is the start time the system
 * reports for the id, compared with the one read when the app started the process.
 *
 * The one implementation of that rule: the server's previews on this computer and the
 * runner's previews in a sandbox (`apps/runner/src/harden/preview.ts`) both end their
 * processes through `familyOf` here.
 */

/** One process, as `ps` lists it. */
export interface ProcessRow {
  pid: number;
  ppid: number;
  /** The id of its process group. */
  pgid: number;
  /** Its start time as the system prints it. With the pid, this names one process. */
  started: string;
}

const isWindows = process.platform === "win32";

export function parseProcessTable(text: string): ProcessRow[] {
  const rows: ProcessRow[] = [];
  for (const line of text.split("\n")) {
    const row = parseProcessLine(line);
    if (row) rows.push(row);
  }
  return rows;
}

/** A number and the whitespace after it, from the start of the text (linear: no backtracking). */
const NUMBER_FIELD = /^(\d+)\s+/;

/**
 * One `ps` line: three numbers, then the start time as printed (its inner spacing kept). Read
 * field by field rather than with one pattern whose lazy tail and trailing spaces would backtrack
 * on a line of many spaces.
 */
function parseProcessLine(line: string): ProcessRow | null {
  let rest = line.trim();
  const numbers: number[] = [];
  for (let i = 0; i < 3; i++) {
    const match = NUMBER_FIELD.exec(rest);
    if (!match) return null;
    numbers.push(Number(match[1]));
    rest = rest.slice(match[0].length);
  }
  if (!rest) return null;
  const [pid, ppid, pgid] = numbers as [number, number, number];
  return { pid, ppid, pgid, started: rest };
}

/**
 * Every process of the machine. Empty where it can't be read (and on Windows). Where `ps` isn't
 * there (a slim container or sandbox image), Linux's `/proc` is read instead.
 */
export function processTable(): ProcessRow[] {
  if (isWindows) return [];
  const ps = spawnSync("ps", ["-A", "-o", "pid=,ppid=,pgid=,lstart="], {
    encoding: "utf8",
    maxBuffer: 16 * 1024 * 1024,
  });
  if (ps.status === 0) return parseProcessTable(ps.stdout);
  return process.platform === "linux" ? procTable() : [];
}

/** Linux reports times in `/proc` in ticks of 1/100 s (`USER_HZ`, the same on every architecture). */
const TICKS_PER_SECOND = 100;

/**
 * One `/proc/<pid>/stat` line as a row, its start time as an ISO date from the boot time and the
 * process's start in ticks after boot: the same text for the same process at every read.
 */
export function parseProcStat(text: string, bootSeconds: number): ProcessRow | null {
  const close = text.lastIndexOf(")");
  const pid = Number(text.slice(0, text.indexOf(" ")));
  if (close < 0 || !Number.isInteger(pid) || pid <= 0) return null;
  // After the command's name: state, ppid, pgrp, ..., starttime (the 22nd field of the line).
  const rest = text
    .slice(close + 2)
    .trim()
    .split(/\s+/);
  const ppid = Number(rest[1]);
  const pgid = Number(rest[2]);
  const ticks = Number(rest[19]);
  if (![ppid, pgid, ticks].every(Number.isInteger)) return null;
  const started = new Date(bootSeconds * 1000 + (ticks * 1000) / TICKS_PER_SECOND).toISOString();
  return { pid, ppid, pgid, started };
}

/** The process table from `/proc`; empty where it can't be read. */
function procTable(root = "/proc"): ProcessRow[] {
  let boot: number;
  let names: string[];
  try {
    boot = Number(readFileSync(`${root}/stat`, "utf8").match(/^btime (\d+)$/m)?.[1]);
    names = readdirSync(root).filter((name) => /^\d+$/.test(name));
  } catch {
    return [];
  }
  if (!Number.isFinite(boot) || boot <= 0) return [];
  const rows: ProcessRow[] = [];
  for (const name of names) {
    try {
      const row = parseProcStat(readFileSync(`${root}/${name}/stat`, "utf8"), boot);
      if (row) rows.push(row);
    } catch {
      // It ended between the two looks.
    }
  }
  return rows;
}

/** The start time of one process, or null when it is gone or can't be read. */
export function startedAt(pid: number, table: ProcessRow[] = processTable()): string | null {
  return table.find((row) => row.pid === pid)?.started ?? null;
}

/** The processes a row's process started, directly or not. */
function descendants(table: readonly ProcessRow[], roots: readonly ProcessRow[]): ProcessRow[] {
  const children = new Map<number, ProcessRow[]>();
  for (const row of table) children.set(row.ppid, [...(children.get(row.ppid) ?? []), row]);
  const found = new Map<number, ProcessRow>();
  const queue = [...roots];
  while (queue.length > 0) {
    const next = queue.shift() as ProcessRow;
    for (const child of children.get(next.pid) ?? []) {
      if (found.has(child.pid) || roots.some((r) => r.pid === child.pid)) continue;
      found.set(child.pid, child);
      queue.push(child);
    }
  }
  return [...found.values()];
}

export interface Leader {
  pid: number;
  /** The leader's start time, read when the app started it. Null: nothing can be proven. */
  started: string | null;
  /**
   * When the app saw the leader end, if it did. Its group can outlive it; a member that
   * started before this moment was in the group while the group was the app's.
   */
  endedAtMs?: number;
}

/**
 * The processes that provably belong to a preview: its leader, the members of the leader's
 * process group, and everything those started. Never the app itself.
 *
 * - The leader counts only while the process with its id has the recorded start time.
 * - With the leader proven, its group is the app's: a group lives as long as it has a member,
 *   and only the process with that id can have made it.
 * - With the leader gone, the group's members count only when the app saw the leader end and
 *   every member started before that, and no process has the leader's id now. Anything else
 *   (a crash the app didn't see, an id that was handed out again) proves nothing: empty.
 */
export function familyOf(
  table: readonly ProcessRow[],
  leader: Leader,
  self: number = process.pid,
): ProcessRow[] {
  if (!leader.started || leader.pid <= 1) return [];
  const current = table.find((row) => row.pid === leader.pid);
  const group = table.filter((row) => row.pgid === leader.pid && row.pid !== leader.pid);
  let proven: ProcessRow[];
  if (current && current.started === leader.started) {
    proven = [current, ...group];
  } else {
    if (current || leader.endedAtMs === undefined) return [];
    const ended = leader.endedAtMs;
    // `ps` prints whole seconds: a member started within the leader's last second counts.
    const before = (row: ProcessRow) => {
      const at = Date.parse(row.started);
      return Number.isFinite(at) && at <= ended + 1_000;
    };
    if (!group.every(before)) return [];
    proven = group;
  }
  return [...proven, ...descendants(table, proven)].filter((row) => row.pid !== self);
}

/** The rows that still name the same processes in a newer table. */
export function stillThere(
  rows: readonly ProcessRow[],
  table: readonly ProcessRow[],
): ProcessRow[] {
  return rows.filter((row) =>
    table.some((now) => now.pid === row.pid && now.started === row.started),
  );
}

/** When this computer started, give or take a second. */
export function bootTimeMs(now: number = Date.now(), uptimeSec: number = uptime()): number {
  return now - uptimeSec * 1000;
}
