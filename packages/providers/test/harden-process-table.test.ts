import { describe, expect, it } from "vitest";
import {
  familyOf,
  parseProcessTable,
  parseProcStat,
} from "../src/harden/dev-preview/process-table";

describe("parseProcessTable", () => {
  it("reads three numbers and the start time with its inner spacing", () => {
    const text =
      "  101     1   101 Sat Nov  9 10:00:00 2026  \n  x y z\n7 8\n 202 101 101 Sun Nov 29 11:22:33 2026\n";
    expect(parseProcessTable(text)).toEqual([
      { pid: 101, ppid: 1, pgid: 101, started: "Sat Nov  9 10:00:00 2026" },
      { pid: 202, ppid: 101, pgid: 101, started: "Sun Nov 29 11:22:33 2026" },
    ]);
  });

  it("stays linear on a line of many spaces (no backtracking)", () => {
    const line = `0 0 0 !${" ".repeat(200_000)}x`;
    const at = performance.now();
    expect(parseProcessTable(line)).toHaveLength(1);
    expect(parseProcessTable(`0 0 0 ${" ".repeat(200_000)}`)).toEqual([]);
    expect(performance.now() - at).toBeLessThan(1_000);
  });
});

/**
 * The process table where `ps` isn't there (a slim sandbox image): Linux's `/proc/<pid>/stat`,
 * read so that the process-family rule works the same in a sandbox (cloud sandboxes C5).
 */
describe("parseProcStat", () => {
  const boot = 1_795_000_000;

  it("reads the pid, parent, group and a start time that is the same at every read", () => {
    const line =
      "4242 (node dev (x)) S 4200 4242 4242 0 -1 4194304 1 0 0 0 5 1 0 0 20 0 7 0 12345 1 2 3";
    const row = parseProcStat(line, boot);
    expect(row).toEqual({
      pid: 4242,
      ppid: 4200,
      pgid: 4242,
      started: new Date(boot * 1000 + 123_450).toISOString(),
    });
    expect(parseProcStat(line, boot)?.started).toBe(row?.started);
  });

  it("gives nothing for a line it can't read", () => {
    expect(parseProcStat("garbage", boot)).toBeNull();
    expect(parseProcStat("12 (x) S y z", boot)).toBeNull();
  });

  it("its rows prove a family as ps's do: leader, group and children", () => {
    const at = (ticks: number) => new Date(boot * 1000 + ticks * 10).toISOString();
    const rows = [
      parseProcStat(`500 (sh) S 1 500 500 0 -1 0 0 0 0 0 0 0 0 0 20 0 1 0 100 1 1`, boot),
      parseProcStat(`501 (node) S 500 500 500 0 -1 0 0 0 0 0 0 0 0 0 20 0 1 0 101 1 1`, boot),
      parseProcStat(`900 (other) S 1 900 900 0 -1 0 0 0 0 0 0 0 0 0 20 0 1 0 90 1 1`, boot),
    ].filter((row) => row !== null);
    const family = familyOf(rows, { pid: 500, started: at(100) }, 1);
    expect(family.map((row) => row.pid).sort()).toEqual([500, 501]);
    // A recorded start time that isn't the process's proves nothing.
    expect(familyOf(rows, { pid: 500, started: at(99) }, 1)).toEqual([]);
  });
});
