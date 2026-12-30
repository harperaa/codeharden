import { isUserApp, type ProcessRow, runsInside } from "@codeden/providers/processes";

export {
  commandLineNamesInside,
  type ProcessRow,
  pathIsInside,
  programPath,
  runsInside,
} from "@codeden/providers/processes";

/** `pid` and every ancestor of it in the table (stopping at loops and unknown parents). */
export function withAncestors(pid: number, rows: readonly ProcessRow[]): Set<number> {
  const parent = new Map(rows.map((r) => [r.pid, r.ppid]));
  const out = new Set<number>();
  for (let p: number | undefined = pid; p !== undefined && p > 0 && !out.has(p); ) {
    out.add(p);
    p = parent.get(p);
  }
  return out;
}

/** `roots` and all their descendants in the table, without `except` and what is under those. */
export function withDescendants(
  roots: Iterable<number>,
  rows: readonly ProcessRow[],
  except: ReadonlySet<number> = new Set(),
): Set<number> {
  const children = new Map<number, number[]>();
  for (const r of rows) {
    if (r.pid === r.ppid) continue;
    children.set(r.ppid, [...(children.get(r.ppid) ?? []), r.pid]);
  }
  const out = new Set<number>();
  const queue = [...roots];
  while (queue.length > 0) {
    const pid = queue.shift() as number;
    if (out.has(pid) || except.has(pid)) continue;
    out.add(pid);
    queue.push(...(children.get(pid) ?? []));
  }
  return out;
}

/**
 * Processes CodeDen's agents (or terminals) started: the runner's descendants. On Windows, also
 * whatever descends from a process that lost its parent after the runner started, such as the
 * shell an agent ran a dev server in, left behind when the agent exited (a process there keeps
 * the pid of a parent that exited). Only rows with start times can be judged orphaned (a parent
 * missing, or younger than its child: a reused pid), so a user's own long-running programs,
 * whose parents went away before the runner started, never count.
 *
 * Linux and macOS give an orphan a new parent (init, or the closest subreaper), so there a
 * parent missing from the table is one the runner can't see, not one that exited: a person's
 * SSH login under root's sshd (`/proc` mounted with `hidepid`), or a `docker exec` shell (its
 * parent is outside the container). Only the runner's descendants count there; what an agent
 * started is remembered from before it stops (`AgentTree`).
 */
export function startedByAgents(
  rows: readonly ProcessRow[],
  runnerPid: number,
  runnerStartedAt: number,
  windows: boolean,
): Set<number> {
  const byPid = new Map(rows.map((r) => [r.pid, r]));
  const roots = [runnerPid];
  if (windows) {
    for (const r of rows) {
      if (r.startedAt === null || r.startedAt < runnerStartedAt) continue;
      const parent = byPid.get(r.ppid);
      const orphaned = !parent || (parent.startedAt !== null && parent.startedAt > r.startedAt);
      if (orphaned) roots.push(r.pid);
    }
  }
  const out = withDescendants(roots, rows);
  out.delete(runnerPid);
  return out;
}

export interface RemovalOptions {
  rows: readonly ProcessRow[];
  runnerPid: number;
  /** CodeDen's own processes (the runner, the server); see `SelectOptions.protect`. */
  protect: readonly number[];
  /** The folder being deleted (an app run from inside it is not a user app). */
  dir: string;
  windows: boolean;
}

/**
 * Processes that may be ended so a folder can be deleted, whenever they started: everything
 * but CodeDen's own processes and what a person started from an app they work in. Each one's
 * ancestry is followed up to the first process that decides:
 * - the runner: an agent started it;
 * - CodeDen or one of its ancestors (the server, the CLI, the desktop app): CodeDen's own;
 * - an app a person works in (`isUserApp`): the person's, like a dev server in their terminal;
 * - a parent that is gone, or younger than its child (a reused pid): whoever started it is
 *   gone, like a dev server an agent started before the runner restarted.
 */
export function endableForRemoval(opts: RemovalOptions): Set<number> {
  const byPid = new Map(opts.rows.map((r) => [r.pid, r]));
  const codeden = new Set<number>();
  for (const pid of opts.protect) for (const p of withAncestors(pid, opts.rows)) codeden.add(p);
  const verdicts = new Map<number, boolean>();
  const endable = (row: ProcessRow): boolean => {
    const chain = new Set<number>();
    let verdict = true;
    for (let current: ProcessRow | undefined = row; current; ) {
      const known = verdicts.get(current.pid);
      if (known !== undefined) {
        verdict = known;
        break;
      }
      if (current.pid === opts.runnerPid) break;
      if (codeden.has(current.pid) || isUserApp(current, opts.dir, opts.windows)) {
        verdict = false;
        break;
      }
      chain.add(current.pid);
      const parent = byPid.get(current.ppid);
      if (!parent || chain.has(parent.pid)) break;
      const { startedAt } = current;
      if (parent.startedAt !== null && startedAt !== null && parent.startedAt > startedAt) break;
      current = parent;
    }
    for (const pid of chain) verdicts.set(pid, verdict);
    return verdict;
  };
  return new Set(opts.rows.filter(endable).map((r) => r.pid));
}

export interface SelectOptions {
  /** The folder whose processes are ended. */
  dir: string;
  rows: readonly ProcessRow[];
  windows: boolean;
  /**
   * CodeDen's own processes (the runner, the server). They, and every ancestor of theirs, are
   * never chosen: ending an ancestor's process tree would take them down with it.
   */
  protect: readonly number[];
  /** Only these processes may be chosen (see `startedByAgents`). */
  allowed: ReadonlySet<number>;
  /** Processes never chosen (the user's own terminals and what runs in them). */
  spare?: ReadonlySet<number>;
}

/**
 * The processes inside `dir` (`runsInside`) that may be ended, by pid.
 * Each is ended with its whole tree (`killTree`), so a process is never chosen when anything
 * that must survive runs under it: it is an ancestor of CodeDen (`protect`), of an app a person
 * works in (an editor opened from a shell in the folder), or of a spared terminal. Nor is one
 * that runs under such an app, even one an agent opened: a shell a person works in there, and
 * what they run in it, are theirs (`runsUnderApp`). Ancestry is followed by parent pid, as tree
 * kills do.
 */
export function processesToEnd(opts: SelectOptions): number[] {
  const apps = new Set(
    opts.rows.filter((r) => isUserApp(r, opts.dir, opts.windows)).map((r) => r.pid),
  );
  const safe = new Set<number>();
  for (const pid of [...opts.protect, ...apps, ...(opts.spare ?? [])]) {
    for (const p of withAncestors(pid, opts.rows)) safe.add(p);
  }
  const codeden = new Set<number>();
  for (const pid of opts.protect) for (const p of withAncestors(pid, opts.rows)) codeden.add(p);
  const byPid = new Map(opts.rows.map((r) => [r.pid, r]));
  return opts.rows
    .filter((r) => r.pid > 0 && !safe.has(r.pid))
    .filter((r) => opts.allowed.has(r.pid))
    .filter((r) => runsInside(opts.dir, r, opts.windows))
    .filter((r) => !runsUnderApp(r, byPid, apps, codeden))
    .map((r) => r.pid);
}

/**
 * Whether one of `apps` (apps a person works in) is an ancestor of `row`, below CodeDen: the
 * walk up stops at the runner, the server or one of their ancestors (`codeden`), so neither the
 * terminal CodeDen was started from nor the desktop app's bundle (macOS) makes every agent's
 * process a person's. It stops too at a parent that is gone, or younger than its child (a
 * reused pid).
 */
function runsUnderApp(
  row: ProcessRow,
  byPid: ReadonlyMap<number, ProcessRow>,
  apps: ReadonlySet<number>,
  codeden: ReadonlySet<number>,
): boolean {
  const visited = new Set([row.pid]);
  for (let current = row; ; ) {
    const parent = byPid.get(current.ppid);
    if (!parent || visited.has(parent.pid)) return false;
    const { startedAt } = current;
    if (parent.startedAt !== null && startedAt !== null && parent.startedAt > startedAt) {
      return false;
    }
    if (codeden.has(parent.pid)) return false;
    if (apps.has(parent.pid)) return true;
    visited.add(parent.pid);
    current = parent;
  }
}
