import { setTimeout as delay } from "node:timers/promises";
import type { ProcessRow } from "./inside";
import { processTable, startOf, windowsTable } from "./table";
import { isAlive } from "./tree";

/** A process by its id and when it started: ids are reused, and then the id is somebody else's. */
export interface Started {
  pid: number;
  startedAt: number;
}

/** Ends exactly these processes and lists every one that runs then. */
export type Round = (ends: readonly Started[]) => Promise<ProcessRow[]>;

/** Two readings of one start: exact on Windows; elsewhere the computer's own start is rounded. */
const SAME_START_MS = process.platform === "win32" ? 2 : 1_500;

export const isSameStart = (a: number | null, b: number | null): boolean =>
  a !== null && b !== null && Math.abs(a - b) <= SAME_START_MS;

/** What was told to end gets this long to do so by itself, where it can be told. */
const POLITE_MS = 500;
/** What was ended gets this long to be gone. */
const GONE_MS = 1_500;

/**
 * PowerShell that ends processes through a handle. While that is held the id can't be reused, so
 * the start time it compares is that of the very process it ends.
 */
function windowsEnds(ends: readonly Started[]): string {
  const list = ends.map(({ pid, startedAt }) => `'${pid} ${Math.round(startedAt)}'`).join(",");
  return [
    "$ended = @()",
    `foreach ($x in @(${list})) { try { $id, $at = $x.Split(' '); $p = [Diagnostics.Process]::GetProcessById([int]$id); $null = $p.Handle; if ([math]::Abs(([DateTimeOffset]$p.StartTime).ToUnixTimeMilliseconds() - [long]$at) -le ${SAME_START_MS}) { $p.Kill(); $ended += $p } } catch {} }`,
    "$clock = [Diagnostics.Stopwatch]::StartNew()",
    `foreach ($p in $ended) { $null = $p.WaitForExit([int][math]::Max(0, ${GONE_MS} - $clock.ElapsedMilliseconds)); $p.Dispose() }`,
    "",
  ].join("; ");
}

/** Elsewhere: politely first, and each looked at again right before it is told. */
async function posixEnds(ends: readonly Started[]): Promise<void> {
  const tell = (name: NodeJS.Signals) =>
    Promise.all(
      ends.map(async ({ pid, startedAt }) => {
        if (isAlive(pid) && isSameStart(await startOf(pid), startedAt)) signal(pid, name);
      }),
    );
  const areGone = async (withinMs: number) => {
    const until = Date.now() + withinMs;
    while (ends.some(({ pid }) => isAlive(pid)) && Date.now() < until) await delay(50);
  };
  await tell("SIGTERM");
  await areGone(POLITE_MS);
  await tell("SIGKILL");
  await areGone(GONE_MS);
}

/** Ends an agent's own process. Its handle is ours, so until its end was heard the id is its own. */
export async function endOwn(pids: readonly number[]): Promise<void> {
  if (process.platform !== "win32") {
    for (const pid of pids) signal(pid, "SIGTERM");
    const until = Date.now() + POLITE_MS;
    while (pids.some(isAlive) && Date.now() < until) await delay(50);
  }
  for (const pid of pids) signal(pid, "SIGKILL");
}

function signal(pid: number, name: NodeJS.Signals): void {
  try {
    process.kill(pid, name);
  } catch {
    // Gone already, or not ours to end: whether it still runs is asked afterwards.
  }
}

const systemRound: Round = async (ends) => {
  if (process.platform === "win32") return windowsTable(ends.length > 0 ? windowsEnds(ends) : "");
  if (ends.length > 0) await posixEnds(ends);
  return processTable();
};

/**
 * Lets many callers share the slow rounds: everyone who asks before one begins gets that one, with
 * what all of them want ended, and only one runs at a time. None began before it was asked for, so
 * none shows less than how things were then.
 */
export function shareRounds(round: Round, gatherMs = 25): Round {
  let next: { ends: Map<number, Started>; rows: Promise<ProcessRow[]> } | undefined;
  let last: Promise<unknown> = Promise.resolve();
  return (ends) => {
    if (!next) {
      const wanted = new Map<number, Started>();
      const rows = (async () => {
        await Promise.all([delay(gatherMs), last.catch(() => undefined)]);
        next = undefined;
        const mine = round([...wanted.values()]);
        last = mine;
        return mine;
      })();
      next = { ends: wanted, rows };
    }
    for (const end of ends) next.ends.set(end.pid, end);
    return next.rows;
  };
}

/** The rounds of every stop on this runner: twenty at once share them. */
export const endThenList: Round = shareRounds(systemRound);
