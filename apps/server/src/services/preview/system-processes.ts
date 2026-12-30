import { execFile, spawn } from "node:child_process";
import { createInterface } from "node:readline";
import { setTimeout as delay } from "node:timers/promises";
import type { Row } from "./ownership";

/**
 * Looking at the system's running programs and ending some of them, with what every system brings:
 * PowerShell on Windows, `ps` and `lsof` elsewhere. Nothing but `node:` imports, for the guard.
 */

export interface Look {
  /** When it was asked for: every program in it had its id then, or started later. */
  at: number;
  rows: Row[];
  /** Who listens on the port that was asked about; null when that can't be told here. */
  listeners: number[] | null;
  /** What was ended first, and when: each surely had its id until then. */
  ended: { pid: number; at: number }[];
}

/** A program to end, by its id and start time. */
export interface End {
  pid: number;
  startedAt: number;
  /** One that has a window by now is a person's, unless this says that it may. */
  mayHaveWindow: boolean;
}

/**
 * Ends exactly these programs, each by itself and never what it started, and lists what runs then.
 * One whose id is another's by now is left alone. Null when the system doesn't say, or not in time.
 */
export type Round = (ends: End[], port: number | null, timeoutMs: number) => Promise<Look | null>;

/** Looks again and again for this long, as often as it can. */
export type Watch = (forMs: number, seen: (look: Look) => void) => Promise<void>;

const windows = process.platform === "win32";

/** What a command printed; null when it couldn't run, or not in time. */
function output(program: string, args: string[], timeout: number): Promise<string | null> {
  return new Promise((resolve) => {
    if (timeout <= 0) return resolve(null);
    const options = {
      timeout,
      windowsHide: true,
      maxBuffer: 64 * 1024 * 1024,
      env: { ...process.env, LC_ALL: "C" },
    };
    // `lsof` fails when nobody listens, which is an answer too.
    execFile(program, args, options, (error, out) =>
      resolve(error && (typeof error.code !== "number" || error.killed) ? null : out),
    );
  });
}

/** .NET counts a time in tenths of microseconds since the year 1. */
const EPOCH_TICKS = 621_355_968_000_000_000n;
const fromTicks = (ticks: string) => Number(BigInt(ticks) - EPOCH_TICKS) / 10_000;
const toTicks = (ms: number) => String(BigInt(Math.round(ms * 10_000)) + EPOCH_TICKS);

/** What was ended gets this long to be gone, so that the list after it doesn't have it any more. */
const GONE_MS = 1_500;

/**
 * Each is held open first, so its id can't pass to another program between the comparison and the
 * end. Only numbers go into the script.
 */
function endsOnWindows(ends: End[]): string {
  if (ends.length === 0) return "";
  const which = ends
    .map((e) => `@(${e.pid}, ${toTicks(e.startedAt)}, ${e.mayHaveWindow ? 1 : 0})`)
    .join(", ");
  return `$held = @()
foreach ($one in @(${which}, $null)) {
  if (-not $one) { continue }
  try {
    $p = [System.Diagnostics.Process]::GetProcessById($one[0])
    [void]$p.Handle
    if ([math]::Abs($p.StartTime.ToUniversalTime().Ticks - $one[1]) -ge 10000) { continue }
    if (-not $one[2] -and $p.MainWindowHandle -ne 0) { continue }
    $p.Kill()
    'e ' + $one[0] + ' ' + [DateTime]::UtcNow.Ticks
    $held += $p
  } catch { }
}
$clock = [System.Diagnostics.Stopwatch]::StartNew()
foreach ($p in $held) { try { [void]$p.WaitForExit([int][math]::Max(0, ${GONE_MS} - $clock.ElapsedMilliseconds)) } catch { } }
`;
}

/**
 * Numbers first, so no language's way to write them matters. A command line is only matched. One
 * that was listed before by the same script is told in short.
 */
const LIST = `$w = @{}
foreach ($p in [System.Diagnostics.Process]::GetProcesses()) { try { if ($p.MainWindowHandle -ne 0) { $w[$p.Id] = 1 } } catch { } }
$text = New-Object System.Text.StringBuilder
foreach ($r in Get-CimInstance Win32_Process -Property ProcessId, ParentProcessId, CreationDate, ExecutablePath, CommandLine) {
  if (-not $r.CreationDate) { continue }
  $id = [string]$r.ProcessId + ' ' + $r.ParentProcessId + ' ' + $r.CreationDate.ToUniversalTime().Ticks + ' ' + [int]$w[[int]$r.ProcessId]
  if ($told[$id]) { [void]$text.Append('s ').Append($id).Append("\`n"); continue }
  # One that has only just begun may not say yet what it is.
  if ($r.ExecutablePath) { $told[$id] = 1 }
  [void]$text.Append('p ').Append($id).Append("\`t").Append($r.ExecutablePath).Append("\`t").Append(($r.CommandLine -replace '[\\r\\n\\t]+', ' ')).Append("\`n")
}
$text.ToString()
`;
const BEGIN = `$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [Text.Encoding]::UTF8
$told = @{}
`;
const POWERSHELL = ["-NoProfile", "-NonInteractive", "-Command"];

/** Reads the lines of `LIST`. `told`: what the same script listed before. */
function rowsOf(lines: string[], told = new Map<string, Row>()): Row[] {
  return lines.flatMap((line): Row[] => {
    const [, kind, id = "", exe, commandLine] =
      /^([ps]) (\d+ \d+ \d+ [01])(?:\t([^\t]*)\t(.*))?$/.exec(line) ?? [];
    const before = told.get(id);
    if (kind === "s" && before) return [before];
    if (kind !== "p") return [];
    const [pid, ppid, ticks = "0", hasWindow] = id.split(" ");
    const row: Row = {
      pid: Number(pid),
      ppid: Number(ppid),
      startedAt: fromTicks(ticks),
      exe: exe || null,
      commandLine: commandLine || null,
      // Never read: Windows tells it nobody but the program itself.
      cwd: null,
      ...(hasWindow === "1" ? { hasWindow: true as const } : {}),
    };
    told.set(id, row);
    return [row];
  });
}
const listenersOn = (port: number) => `
Get-CimInstance -Namespace 'root/StandardCimv2' -ClassName MSFT_NetTCPConnection -Filter 'State = 2 AND LocalPort = ${port}' |
  ForEach-Object { 'l ' + $_.OwningProcess }
`;

const onWindows: Round = async (ends, port, timeout) => {
  const at = Date.now();
  const script = `${BEGIN}${endsOnWindows(ends)}${LIST}${port ? listenersOn(port) : ""}'done'`;
  const out = await output("powershell.exe", [...POWERSHELL, script], timeout);
  const lines = out?.trim().split(/\r?\n/) ?? [];
  if (lines.at(-1) !== "done") return null;
  const said = (kind: string) =>
    lines.flatMap((line) => (line.startsWith(`${kind} `) ? [line.split(" ")] : []));
  return {
    at,
    rows: rowsOf(lines),
    listeners: [...new Set(said("l").map(([, pid]) => Number(pid)))],
    ended: said("e").map(([, pid, ticks]) => ({ pid: Number(pid), at: fromTicks(ticks ?? "0") })),
  };
};

/** One PowerShell lists again and again: to start it takes as long as to list. */
const watchOnWindows: Watch = async (forMs, seen) => {
  const script = `${BEGIN}$clock = [System.Diagnostics.Stopwatch]::StartNew()
while ($clock.ElapsedMilliseconds -lt ${forMs}) {
't ' + [DateTime]::UtcNow.Ticks
${LIST}'done'
}`;
  const child = spawn("powershell.exe", [...POWERSHELL, script], {
    windowsHide: true,
    stdio: ["ignore", "pipe", "ignore"],
  });
  child.once("error", () => {});
  const told = new Map<string, Row>();
  let lines: string[] = [];
  for await (const line of createInterface({ input: child.stdout })) {
    lines.push(line.trim());
    if (line.trim() !== "done") continue;
    const at = fromTicks(lines.find((l) => l.startsWith("t "))?.slice(2) ?? "0");
    seen({ at, rows: rowsOf(lines, told), listeners: null, ended: [] });
    lines = [];
  }
};

const STARTED = String.raw`(\w{3}\s+\w{3}\s+\d+\s+[\d:]+\s+\d{4})`;

/** Asked to end first, as a person would in a terminal, and made to after this long. */
const POLITE_MS = 2_500;

async function endElsewhere(ends: End[], timeout: number): Promise<Look["ended"]> {
  if (ends.length === 0) return [];
  const told = ends.filter(({ pid }) => signal(pid, "SIGTERM"));
  const until = Date.now() + Math.min(POLITE_MS, timeout);
  while (told.some(({ pid }) => signal(pid, 0)) && Date.now() < until) await delay(50);
  const late = told.filter(({ pid }) => signal(pid, 0));
  if (late.length > 0) {
    // Its id may be another's by now.
    const ids = late.map(({ pid }) => pid).join(",");
    const now = await output("ps", ["-o", "pid=,lstart=", "-p", ids], timeout);
    for (const { pid, startedAt } of late) {
      const line = new RegExp(String.raw`^\s*${pid}\s+${STARTED}`, "m").exec(now ?? "");
      if (Math.abs(Date.parse(line?.[1] ?? "") - startedAt) <= 1_500) signal(pid, "SIGKILL");
    }
  }
  return told.map(({ pid }) => ({ pid, at: Date.now() }));
}

const elsewhere: Round = async (ends, port, timeout) => {
  const at = Date.now();
  const ended = await endElsewhere(ends, timeout);
  const left = timeout - (Date.now() - at);
  const [table, listening] = await Promise.all([
    output("ps", ["-A", "-ww", "-o", "pid=,ppid=,pgid=,lstart=,command="], left),
    port ? output("lsof", ["-nP", `-iTCP:${port}`, "-sTCP:LISTEN", "-t"], left) : "",
  ]);
  if (!table) return null;
  const entry = new RegExp(String.raw`^\s*(\d+)\s+(\d+)\s+(\d+)\s+${STARTED}\s*(.*)$`);
  const rows = table.split("\n").flatMap((line): Row[] => {
    const match = entry.exec(line);
    const startedAt = Date.parse(match?.[4] ?? "");
    if (!match || Number.isNaN(startedAt)) return [];
    const [pid = 0, ppid = 0, group = 0] = match.slice(1, 4).map(Number);
    return [{ pid, ppid, group, startedAt, exe: null, commandLine: match[5] || null, cwd: null }];
  });
  const listeners = listening === null ? null : (listening.match(/\d+/g) ?? []).map(Number);
  return { at, rows, listeners, ended };
};

/** Signals a program, or with a negative number a process group. False when it is gone. */
export function signal(pid: number, name: NodeJS.Signals | 0): boolean {
  try {
    return process.kill(pid, name);
  } catch {
    return false;
  }
}

const watchElsewhere: Watch = async (forMs, seen) => {
  for (const until = Date.now() + forMs; Date.now() < until; await delay(200)) {
    const look = await elsewhere([], null, forMs);
    if (look) seen(look);
  }
};

export const round: Round = windows ? onWindows : elsewhere;
export const watch: Watch = windows ? watchOnWindows : watchElsewhere;
