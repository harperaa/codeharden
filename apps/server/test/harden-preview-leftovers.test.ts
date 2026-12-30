import { mkdtempSync, readdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import {
  type AppRecord,
  clockNow,
  endEarlier,
  writeRecord,
} from "../src/services/preview/leftovers";
import type { Row } from "../src/services/preview/ownership";
import type { Round } from "../src/services/preview/system-processes";
import { removeTree } from "./support/remove-tree";

/**
 * What a stop, and the server's next start, end of an app (`services/preview/`): only programs
 * that its own command started, one by one, and of those never one that a person or something else
 * may be using. An id that was given out again and a file of the app that is open prove nothing.
 */
let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "codeden-leftovers-"));
});
afterEach(() => removeTree(dir));

const HOUR = 60 * 60_000;
const since = Date.now() - 10 * 60_000;
const folder =
  process.platform === "win32" ? "C:\\home\\factory-apps\\1a2b" : "/home/me/factory-apps/1a2b";
const node = "C:\\Program Files\\nodejs\\node.exe";
const row = (pid: number, ppid: number, after: number, more: Partial<Row> = {}): Row => {
  const exe = more.exe ?? node;
  return {
    pid,
    ppid,
    startedAt: since + after,
    commandLine: `"${exe}" server.mjs`,
    cwd: null,
    ...more,
    exe,
  };
};
const record = (more: Partial<AppRecord> = {}): AppRecord => ({
  projectId: "p-1",
  since,
  endedAt: null,
  folder,
  // The launcher ended long ago; the server it started was seen.
  members: [
    { pid: 100, from: since, to: since + 5, until: since + 20_000 },
    { pid: 200, from: since + 100, to: since + 100, until: since + 20_000 },
  ],
  address: null,
  isClockBack: false,
  isLeft: false,
  lookedAt: since + 30_000,
  clock: clockNow(),
  ...more,
});

/** A computer with these programs on it. */
function computer(rows: Row[]) {
  const ended: number[] = [];
  let looks = 0;
  const round: Round = async (ends) => {
    looks += 1;
    ended.push(...ends.map((e) => e.pid));
    const at = Date.now();
    const left = rows.filter((r) => !ended.includes(r.pid));
    return { at, rows: left, listeners: [], ended: ends.map(({ pid }) => ({ pid, at })) };
  };
  return { round, ended, looks: () => looks };
}

it("ends what the app started, and nobody else's program", async () => {
  writeRecord(join(dir, "app.json"), record());
  writeFileSync(join(dir, "broken.json"), "{");
  const ours = [
    row(200, 100, 100),
    row(201, 200, 300_000),
    // Left behind by the launcher, and never seen.
    row(202, 100, 15_000),
  ];
  const theirs = [
    // The launcher's id, given out again, and what its new owner started.
    row(100, 1, 120_000, { exe: "C:\\tools\\backup.exe" }),
    row(300, 100, 130_000),
    // Older than the program that has its parent's id now.
    row(301, 200, -60_000),
    // An editor the app opened itself, and what a person runs in it.
    row(303, 200, 50_000, { exe: "C:\\apps\\Code.exe" }),
    row(304, 303, 51_000),
    // Another program with a window, a database, and what they started.
    row(305, 200, 52_000, { exe: "C:\\apps\\Paint.exe", hasWindow: true }),
    row(306, 305, 53_000),
    row(307, 200, 54_000, { exe: "C:\\db\\redis-server.exe" }),
    // Run by a person in that very folder, from their terminal.
    row(400, 1, -90_000, { exe: "C:\\apps\\WindowsTerminal.exe" }),
    row(401, 400, 60_000, { commandLine: `node ${join(folder, "server.mjs")}` }),
  ];
  const { round, ended } = computer([...ours, ...theirs]);
  expect(await endEarlier(dir, { round })).toEqual([]);
  expect(ended.sort()).toEqual(ours.map((r) => r.pid));
  expect(readdirSync(dir)).toEqual([]);
});

it("only tells of what may be the app's: a file of it that is open proves nothing", async () => {
  const file = join(dir, "app.json");
  // A person's program, whose terminal has closed, with a file of the app's folder open.
  const typora = row(302, 999, 40_000, {
    exe: "C:\\apps\\Typora.exe",
    commandLine: `Typora.exe ${join(folder, "README.md")}`,
  });
  writeRecord(file, record());
  const first = computer([typora]);
  const told = { projectId: "p-1", file, address: null, who: [{ pid: 302, name: "Typora.exe" }] };
  expect(await endEarlier(dir, first)).toEqual([told]);

  // Something held the app's output when it was stopped: said again after the next start, and as
  // long as a program runs that it may be.
  writeRecord(file, record({ isLeft: true, endedAt: since + 60_000 }));
  const second = computer([row(310, 999, 40_000), row(311, 999, 90_000)]);
  const [left] = await endEarlier(dir, second);
  expect(left?.who).toEqual([{ pid: 310, name: "node.exe" }]);
  expect([...first.ended, ...second.ended]).toEqual([]);
  expect(readdirSync(dir)).toEqual(["app.json"]);
  expect(await endEarlier(dir, computer([row(311, 999, 90_000)]))).toEqual([]);
  expect(readdirSync(dir)).toEqual([]);
});

it("doesn't go by the clock alone", async () => {
  const file = join(dir, "app.json");
  const { up, now } = clockNow();
  // Set ahead since: still the same programs, and no restart of the computer.
  writeRecord(file, record({ clock: { up, now: now - 3 * HOUR } }));
  const ahead = computer([row(200, 100, 100)]);
  expect(await endEarlier(dir, ahead)).toEqual([]);
  expect(ahead.ended).toEqual([200]);

  // Set back since: another program got the launcher's id, and the times of what it started fit.
  writeRecord(file, record({ clock: { up, now: now + 3 * HOUR } }));
  const back = computer([row(200, 100, 100), row(320, 100, 10_000)]);
  expect((await endEarlier(dir, back))[0]?.who).toEqual([{ pid: 320, name: "node.exe" }]);
  expect(back.ended).toEqual([200]);

  // The computer was started again: no id means anything, and nobody looks.
  writeRecord(file, record({ clock: { up: up + HOUR, now } }));
  const restarted = computer([row(200, 100, 100)]);
  expect(await endEarlier(dir, restarted)).toEqual([]);
  expect(restarted.looks()).toBe(0);
  expect(readdirSync(dir)).toEqual([]);
});
