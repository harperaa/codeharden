import { mkdirSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { createConnection } from "node:net";
import { uptime } from "node:os";
import { join } from "node:path";
import {
  isSurelyOther,
  type Known,
  learned,
  type Member,
  maybeOurs,
  mayHaveWindow,
  oursAmong,
  type Program,
  type Row,
  toldAs,
} from "./ownership";
import { type Look, type Round, round } from "./system-processes";

/**
 * What an app preview started, written down while it runs, and ending what is left of it. Nothing
 * but `node:` imports and its neighbours, for the guard.
 */

/** One command of an app preview: a file in `<home>/previews`, there for as long as it may run. */
export interface AppRecord extends Omit<Known, "group"> {
  projectId: string;
  /** Every program known to be of it, the one that was started first. */
  members: Member[];
  /** Where the app answers, once that is known. */
  address: string | null;
  /** Something of it was surely left when it was stopped, and nobody could tell which program. */
  isLeft: boolean;
  /** When the guard last looked: it stops some time after the app's start (`LOOKS_MS`). */
  lookedAt: number;
  /** The clock when this was last written. */
  clock: Clock;
}

/**
 * The computer's clock against the time since it was started, in milliseconds. That goes on by
 * itself and nobody can set it, so when the two disagree the clock was changed.
 */
export interface Clock {
  up: number;
  now: number;
}

export const clockNow = (): Clock => ({ up: uptime() * 1000, now: Date.now() });

/** Two counters drift apart by themselves, by some seconds a day. */
const DRIFT_MS = 2_000;
const DRIFT_SHARE = 0.0002;

/** Notes in a record when the clock was set back: a later program can seem to be an earlier one. */
export function watchClock(record: AppRecord, clock = clockNow()): void {
  const passed = clock.up - record.clock.up;
  const set = clock.now - record.clock.now - passed;
  if (set < -(DRIFT_MS + Math.abs(passed) * DRIFT_SHARE)) record.isClockBack = true;
  record.clock = clock;
}

/** The computer was started since: nothing from before that runs. */
const wasRestarted = (record: AppRecord, clock: Clock) => clock.up < record.clock.up - 1_000;

export function listening(url: string): Promise<boolean> {
  const target = new URL(url);
  return new Promise<boolean>((resolve) => {
    const socket = createConnection({
      host: target.hostname.replace(/[[\]]/g, ""),
      port: Number(target.port || (target.protocol === "https:" ? 443 : 80)),
    });
    const finish = (ready: boolean) => {
      socket.destroy();
      resolve(ready);
    };
    socket
      .setTimeout(800, () => finish(false))
      .once("connect", () => finish(true))
      .once("error", () => finish(false));
  });
}

/** What ends with the app and runs now, what of it stays, and every program there is. */
export interface Seen {
  ends: Row[];
  stays: Row[];
  rows: Row[];
}

/** How to look and end, and what only the guard knows. */
export interface Means {
  round?: Round;
  /** The process group that is still the app's (macOS and Linux). */
  group?: () => number | undefined;
  /** Seen a moment ago, to be ended without looking first. */
  first?: Row[];
}

/** One round: ends these and looks what runs then. Null without a look. */
async function next(
  record: AppRecord,
  ends: Row[],
  timeoutMs: number,
  means: Means,
): Promise<Seen | null> {
  const which = ends.map((row) => ({
    pid: row.pid,
    startedAt: row.startedAt,
    mayHaveWindow: mayHaveWindow(row, record.folder),
  }));
  const look = await (means.round ?? round)(which, null, timeoutMs);
  return look && take(record, look, means);
}

/** Adds to the record what is surely of the app: known, it can be ended. */
export function take(record: AppRecord, look: Look, means: Means = {}): Seen {
  watchClock(record);
  for (const { pid, at } of look.ended) {
    // What it started between the last look and its end is the app's too.
    const member = record.members.findLast((m) => m.pid === pid);
    if (member) member.until = Math.max(member.until, at);
  }
  const found = oursAmong(look.rows, { ...record, group: means.group?.() }, Date.now());
  record.members = learned(record.members, found, look.at);
  return { ...found, rows: look.rows };
}

/** Looks what runs. */
export const learn = (record: AppRecord, timeoutMs: number, means: Means = {}) =>
  next(record, [], timeoutMs, means);

/**
 * Ends every program of the app that ends with it, one by one, again until a look finds none. Says
 * what there was at that last look, or null when it couldn't be seen through in time.
 */
export async function endLeftovers(
  record: AppRecord,
  withinMs: number,
  means: Means = {},
): Promise<Seen | null> {
  const until = Date.now() + withinMs;
  let ends = means.first ?? [];
  for (let left = withinMs; left > 0; left = until - Date.now()) {
    const seen = await next(record, ends, left, means);
    if (!seen) return null;
    if (seen.ends.length === 0) return seen;
    ends = seen.ends;
  }
  return null;
}

/** What may be the app's and can't be proven to be, for a person to look at. */
export const maybeLeft = (record: AppRecord, rows: Row[], isLeft = record.isLeft): Program[] =>
  maybeOurs(rows, record, isLeft, Date.now()).map(toldAs);

// ---------------------------------------------------------------- the files

export const recordsDir = (home: string) => join(home, "previews");

/** Written beside and moved into place, so a file is never half written. */
export function writeRecord(file: string, record: AppRecord): void {
  mkdirSync(join(file, ".."), { recursive: true });
  writeFileSync(`${file}.new`, JSON.stringify(record));
  renameSync(`${file}.new`, file);
}

export function forgetRecord(file: string): void {
  rmSync(file, { force: true });
}

/** The records in a folder. One that can't be read says nothing, so it goes. */
export function readRecords(dir: string): { file: string; record: AppRecord }[] {
  let names: string[];
  try {
    names = readdirSync(dir);
  } catch {
    return [];
  }
  return names.flatMap((name) => {
    const file = join(dir, name);
    const record = name.endsWith(".json") ? parseRecord(file) : null;
    if (record) return [{ file, record }];
    forgetRecord(file);
    return [];
  });
}

export function parseRecord(file: string): AppRecord | null {
  try {
    const r = JSON.parse(readFileSync(file, "utf8")) as AppRecord;
    const isTime = (n: unknown) => typeof n === "number" && Number.isFinite(n);
    const isWhole =
      typeof r.projectId === "string" &&
      typeof r.folder === "string" &&
      [r.since, r.lookedAt, r.clock.up, r.clock.now].every(isTime) &&
      (r.endedAt === null || isTime(r.endedAt)) &&
      (r.address === null || URL.canParse(r.address)) &&
      Array.isArray(r.members) &&
      r.members.every((m) => [m.pid, m.from, m.to, m.until].every(isTime));
    return isWhole ? r : null;
  } catch {
    return null;
  }
}

/** How long the look at one app from before may take. Nobody waits for it but its next start. */
const EACH_MS = 30_000;

/** What may be left of an app from before, and can't be proven to be. */
export interface Unsure {
  projectId: string;
  file: string;
  /** Where something still answers as the app did; null when nothing does. */
  address: string | null;
  /** The programs that may be it; none when the system doesn't say. */
  who: Program[];
}

/**
 * At the server's start: ends what is left of the apps from before, when neither the server nor
 * the guard lived to do it. By the same proof as ever, so a program with an id that was given out
 * again, and one a person started, is never touched. What may be left all the same is told, and its
 * record kept until it is gone or the person has seen to it.
 */
export async function endEarlier(
  dir: string,
  means: Means = {},
  clock = clockNow(),
): Promise<Unsure[]> {
  const unsure: Unsure[] = [];
  for (const { file, record } of readRecords(dir)) {
    if (!wasRestarted(record, clock)) {
      watchClock(record, clock);
      const seen = await endLeftovers(record, EACH_MS, means);
      const who = seen ? maybeLeft(record, seen.rows) : [];
      const answers = await answering(record, means);
      if (answers) unsure.push({ projectId: record.projectId, file, ...answers });
      else if (who.length > 0)
        unsure.push({ projectId: record.projectId, file, address: null, who });
      if (!seen || answers || who.length > 0) {
        writeRecord(file, record);
        continue;
      }
    }
    forgetRecord(file);
  }
  return unsure;
}

/** Who answers at the app's address, unless that is nobody, or surely someone else. */
async function answering(
  record: AppRecord,
  means: Means,
): Promise<Pick<Unsure, "address" | "who"> | null> {
  const { address } = record;
  if (!address || !(await listening(address))) return null;
  const port = Number(new URL(address).port) || null;
  const look = await (means.round ?? round)([], port, EACH_MS);
  if (!look?.listeners) return { address, who: [] };
  const pid = look.listeners.find((id) => !isSurelyOther(id, look.rows, record));
  if (pid === undefined) return null;
  const row = look.rows.find((r) => r.pid === pid);
  return { address, who: row ? [toldAs(row)] : [] };
}
