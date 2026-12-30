import {
  endsWithCommand,
  isShell,
  isTool,
  isUserApp,
  type ProcessRow,
  pathIsInside,
  programName,
  programPath,
  runsInside,
} from "@codeden/providers/processes";

/**
 * Which running programs are an app's and end with it. An app's are the programs that its command
 * started, and what those started: told from process ids, parent ids and start times. Ids are given
 * out again, so an id by itself never proves anything: every rule here also needs a time at which
 * that id was surely ours. To have a file of the app's folder open proves nothing either: a person
 * may be looking at it. Of the app's programs, what ends is decided by the one rule that agents are
 * stopped by too (`belongs.ts` in the providers' `processes`).
 *
 * Pure: the guard (`guard.ts`), the server and its next start share it.
 */

/** A running program as the system lists it. Its command line can hold secrets: only matched. */
export interface Row extends ProcessRow {
  startedAt: number;
  /** Its process group (macOS and Linux). */
  group?: number;
}

/** A program of ours: started between `from` and `to`, and it surely had its id until `until`. */
export interface Member {
  pid: number;
  from: number;
  to: number;
  until: number;
}

/** An app as far as it is known. */
export interface Known {
  /** Its own checkout. */
  folder: string;
  members: Member[];
  /** Before anything of it was started, and once it was ended. */
  since: number;
  endedAt: number | null;
  /** The computer's clock was set back since, so times don't prove who came first. */
  isClockBack: boolean;
  /** The process group that is still surely the app's (macOS and Linux, and only in the guard). */
  group?: number | undefined;
}

const windows = process.platform === "win32";
/**
 * How far two readings of one start time may be apart: Windows tells it exactly (a member's own
 * window is in whole milliseconds), `ps` in seconds.
 */
const SLACK_MS = windows ? 1 : 1_500;

const isMember = (row: Row, m: Member) =>
  row.pid === m.pid && row.startedAt >= m.from - SLACK_MS && row.startedAt <= m.to + SLACK_MS;

/** Started by `m` while `m` surely had its id: also when `m` has ended since. */
const isChildOf = (row: Row, m: Member) =>
  row.ppid === m.pid && row.startedAt >= m.from - SLACK_MS && row.startedAt <= m.until;

/** Its parent has ended, so its id says nothing: another program may have it by now. */
const isOrphan = (row: Row, byId: ReadonlyMap<number, Row>) => {
  const parent = byId.get(row.ppid);
  return !parent || parent.pid === row.pid || parent.startedAt > row.startedAt;
};
const idsOf = (rows: Row[]) => new Map(rows.map((r) => [r.pid, r]));

/** The host of a console ends with the last program in it, whosever that is. */
const isConsole = (row: Row) => programName(row) === "conhost";

/** A runtime with a window is the app itself, when that is one with a window. A shell is not. */
const isRuntime = (row: Row) => isTool(row) && !isShell(row);

/** Whether a program of the app may be ended although it has a window. */
export function mayHaveWindow(row: Row, folder: string): boolean {
  const program = programPath(row);
  return isRuntime(row) || (program !== null && pathIsInside(folder, program, windows));
}

/** Whether a program that the app started ends with it. */
function endsWithApp(row: Row, folder: string): boolean {
  // Nobody can say what it is.
  if (!programPath(row)) return false;
  if (row.hasWindow && isRuntime(row)) return true;
  return endsWithCommand(row, { dir: folder, windows });
}

/**
 * The programs of the app among `rows`: those that end with it, and those that stay, since a
 * person or something else may be using them (an editor the app opened, a database it started).
 * What runs under one that stays is not the app's.
 */
export function oursAmong(rows: Row[], known: Known, now: number): { ends: Row[]; stays: Row[] } {
  const { members, folder, group, isClockBack } = known;
  const byId = idsOf(rows);
  const doesStay = new Set(rows.filter((r) => !endsWithApp(r, folder)).map((r) => r.pid));
  // One that turned out to be a person's, such as when its window opened, started nothing for us.
  const parents = members.filter((m) => {
    const row = byId.get(m.pid);
    return !row || !isMember(row, m) || !doesStay.has(row.pid);
  });
  const ends = new Map<number, Row>();
  const stays = new Map<number, Row>();
  const isUnderOneThatStays = (row: Row) => {
    const seen = new Set<number>();
    for (let at = byId.get(row.ppid); at && at.group === row.group && !seen.has(at.pid); ) {
      if (doesStay.has(at.pid)) return true;
      seen.add(at.pid);
      at = byId.get(at.ppid);
    }
    return false;
  };
  const isOurs = (row: Row): boolean => {
    if (members.some((m) => isMember(row, m))) return true;
    // From the future: the clock was set back, and nobody can say when it started.
    if (row.startedAt > now + SLACK_MS) return false;
    if (!isClockBack && parents.some((m) => isChildOf(row, m))) return true;
    const parent = ends.get(row.ppid);
    if (parent && row.startedAt >= parent.startedAt) return true;
    // The group we made: it is inherited, and nobody joins it from outside.
    if (row.group === undefined || isUnderOneThatStays(row)) return false;
    return (
      row.group === group ||
      (members.some((m) => m.pid === row.group) &&
        [...ends.values()].some((o) => o.group === row.group))
    );
  };
  const candidates = rows.filter((r) => r.pid !== process.pid && !isConsole(r));
  for (let before = -1; before !== ends.size; ) {
    before = ends.size;
    for (const row of candidates) {
      if (ends.has(row.pid) || stays.has(row.pid) || !isOurs(row)) continue;
      (doesStay.has(row.pid) ? stays : ends).set(row.pid, row);
    }
  }
  return { ends: [...ends.values()], stays: [...stays.values()] };
}

/**
 * What is known of ours after a look at `rows` that began at `at`: the programs found still had
 * their ids then, so what they started before that is theirs, even once they are gone.
 */
export function learned(
  members: Member[],
  { ends, stays }: { ends: Row[]; stays: Row[] },
  at: number,
): Member[] {
  const kept = members
    .filter((m) => !stays.some((r) => isMember(r, m)))
    .map((m) => {
      const row = ends.find((r) => isMember(r, m));
      return row ? { ...m, until: Math.max(m.until, at) } : m;
    });
  const added = ends
    .filter((r) => !members.some((m) => isMember(r, m)))
    .map(({ pid, startedAt }) => ({
      pid,
      from: startedAt,
      to: startedAt,
      until: Math.max(startedAt, at),
    }));
  return [...kept, ...added];
}

/** Programs that take in whatever lost its parent, so being under one says nothing. */
const ADOPTS = new Set(["init", "launchd", "systemd"]);

/**
 * What may be the app's and can't be proven to be, for a person to look at and never to end: it
 * lost its parent and started while the app ran. That fits other programs too, so it takes one more
 * sign: something of the app surely is left (`isLeft`), it runs from the app's folder, or nobody
 * lived to see the app's end and it is a runtime that started while the guard was still looking
 * (`lookedAt`), as what an app starts at its own start does.
 */
export function maybeOurs(
  rows: Row[],
  known: Known & { lookedAt: number },
  isLeft: boolean,
  now: number,
): Row[] {
  const { folder, since, endedAt, isClockBack, members, lookedAt } = known;
  const byId = idsOf(rows);
  const { ends, stays } = oursAmong(rows, known, now);
  const sure = new Set([...ends, ...stays].map((r) => r.pid));
  const isAlone = (row: Row) =>
    isOrphan(row, byId) || ADOPTS.has(programName(byId.get(row.ppid) as Row));
  const isInTime = (row: Row) =>
    row.startedAt >= since - SLACK_MS && row.startedAt <= (endedAt ?? now) + SLACK_MS;
  return rows.filter((row) => {
    if (row.pid === process.pid || sure.has(row.pid) || isConsole(row)) return false;
    if (!endsWithApp(row, folder) || !isAlone(row)) return false;
    const isFromFolder = runsInside(folder, row, windows);
    // Without times to go by, only what names the folder or one of the app's programs is told.
    if (isClockBack) return isFromFolder || members.some((m) => m.pid === row.ppid);
    const isFromItsStart = endedAt === null && isRuntime(row) && row.startedAt <= lookedAt;
    return isInTime(row) && (isLeft || isFromFolder || isFromItsStart);
  });
}

/**
 * Whether a program surely isn't ours: it, or a parent it surely has, started before we started
 * anything (`since`). Without that proof it may be a program of ours that lost its parent.
 */
export function isSurelyOther(
  pid: number,
  rows: Row[],
  { since, isClockBack }: Pick<Known, "since" | "isClockBack">,
): boolean {
  if (isClockBack) return false;
  const byId = idsOf(rows);
  for (let row = byId.get(pid); row; ) {
    if (ADOPTS.has(programName(row))) return false;
    if (row.startedAt < since - SLACK_MS) return true;
    if (isOrphan(row, byId)) return false;
    row = byId.get(row.ppid);
  }
  return false;
}

/** A program as it is named to a person: its file and its id, never its command line. */
export interface Program {
  pid: number;
  name: string;
}

export const toldAs = (row: Row): Program => ({
  pid: row.pid,
  name: programPath(row)?.split(/[\\/]/).pop() || "a program",
});

/** The ones worth telling: a person sees their own editor or browser anyway. */
export const worthTelling = (stays: Row[], folder: string): Program[] =>
  stays.filter((r) => !isUserApp(r, folder, windows)).map(toldAs);
