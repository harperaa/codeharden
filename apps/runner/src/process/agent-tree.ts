import { setTimeout as delay } from "node:timers/promises";
import { type AgentProcess, wordsOf } from "@codeden/providers";
import { isTool, programName } from "@codeden/providers/processes";
import {
  isPartOfServer,
  isPersons,
  isToolServer,
  isWork,
  type Place,
  type Scope,
  type ToolServer,
} from "./belongs";
import { endThenList, isSameStart, type Round, type Started } from "./end";
import { type ProcessRow, runsInside, withAncestors, withDescendants } from "./inside";

export interface AgentTreeOptions {
  /** The session's folder. */
  dir: string;
  /** The MCP servers the agent was told to start for its session: they end with it. */
  servers?: readonly ToolServer[];
  /** Never ended, with everything they started: the person's terminals and other sessions' agents. */
  spared?: () => Iterable<number>;
  /** CodeDen's server, never ended either. This runner may be among what it started. */
  server?: (() => number | undefined) | undefined;
  /** When the runner of the agent was started; without it, this one. */
  since?: number;
  log?: ((message: string) => void) | undefined;
  /** Ends processes and lists those that run (tests). */
  round?: Round;
}

/** What a stop couldn't end, or couldn't make sure of. */
export interface Remains {
  /** A process of the agent itself. */
  agent: boolean;
  /** Programs that should have ended, by name and id. */
  programs: string[];
  /** Commands the agent was running and didn't say were over: nobody knows which processes are theirs. */
  commands: string[];
  /** The processes couldn't be listed in time, so nobody knows whether more of them run. */
  isUnsure: boolean;
}

/** Nothing is left that should have ended. */
export const CLEAR: Remains = { agent: false, programs: [], commands: [], isUnsure: false };

/** What a process is to the agent: itself, one of its MCP servers, or something it started. */
type Kin = "agent" | "server" | "started";
interface Seen extends Started {
  kin: Kin;
  /** For what it started: whether it is the work's (`belongs.ts`). */
  isWork: boolean;
  name: string;
}
/** Whose children to look for, and when those can have started. */
interface Parent {
  pid: number;
  from: number;
  until: number;
  kin: Kin;
  isWork: boolean;
}

/** A start time may be told a clock tick earlier than the moment Node took it. */
const CLOCK_SLACK_MS = 1_000;
/** A process can start another while it is being ended, so look again, but not for ever. */
const ROUNDS = 4;
const RUNNER_STARTED_AT = Date.now() - process.uptime() * 1000;

/**
 * What an agent started, by its own process ids: told from parent ids and start times alone. Look
 * at it while the agent still runs: once a shell in between has ended, nothing connects what it
 * started with the agent any more, but what was seen is remembered, by id and start time. What of
 * it ends is decided in `belongs.ts`; it is ended process by process, never by a tree kill, which
 * would follow parent ids that belong to somebody else by now.
 *
 * On Windows, what had already lost its parent before the first look, as a server does whose shell
 * exited, is found by the worktree it names. Elsewhere such a process has another parent by then,
 * and nobody can tell who started it.
 */
export class AgentTree {
  /** What runs of it, as of the last look. */
  private running: readonly Seen[] = [];
  /**
   * All there ever was, and when each was first missing. On Windows a process keeps the id of its
   * parent after that has ended, and until then its children are its own.
   */
  private readonly past: (Seen & { goneBy?: number })[] = [];
  /** What the agent's own programs are called, launchers left out. */
  private readonly names = new Set<string>();
  /** It was looked at while the agent still ran, so nothing can have been missed. */
  private isWhole = false;

  constructor(
    private readonly agent: () => readonly AgentProcess[],
    private readonly opts: AgentTreeOptions,
  ) {}

  /** Remembers what runs under the agent now. Never throws. */
  async look(): Promise<void> {
    const running = () => this.agent().filter((own) => own.endedAt === undefined).length;
    const before = running();
    const rows = await this.round([]);
    if (!rows) return;
    this.under(rows);
    if (before > 0 && running() === before) this.isWhole = true;
  }

  /**
   * Ends what the scope says and tells what is left of it after this long. What was asked for goes
   * on after that, so asking again later may find it gone.
   */
  async end(scope: Scope, withinMs: number): Promise<Remains> {
    const isLooking = scope === "worktree" || (this.opts.servers ?? []).length > 0;
    let ends = this.chosen(scope);
    if (!isLooking && ends.length === 0) return CLEAR;
    // Of the agent's own children Windows tells the parent also afterwards.
    const isSure = this.isWhole || (scope === "agent" && process.platform === "win32");
    const late = new AbortController();
    const deadline = delay(withinMs, null, { signal: late.signal });
    deadline.catch(() => undefined);
    const isAgent = () => ends.some((seen) => seen.kin === "agent");
    try {
      for (let round = 0; round < ROUNDS; round++) {
        const rows = await Promise.race([this.round(ends), deadline]);
        if (!rows) return { ...CLEAR, agent: isAgent(), programs: names(ends), isUnsure: true };
        this.under(rows);
        ends = this.chosen(scope);
        if (ends.length === 0) return { ...CLEAR, isUnsure: isLooking && !isSure };
      }
    } finally {
      late.abort();
    }
    this.opts.log?.(`${ends.length} process(es) of an ended agent still run: ${names(ends)}`);
    return { ...CLEAR, agent: isAgent(), programs: names(ends) };
  }

  /** Whether something of what it started was left because nobody can place it. */
  get hasUnplaced(): boolean {
    return this.running.some(({ kin, isWork }) => kin === "started" && !isWork);
  }

  private async round(ends: readonly Started[]): Promise<ProcessRow[] | null> {
    try {
      return await (this.opts.round ?? endThenList)(ends);
    } catch (error) {
      this.opts.log?.(`could not list the processes of an agent: ${(error as Error).message}`);
      return null;
    }
  }

  /** Of what ran at the last look, what ends. */
  private chosen(scope: Scope): Seen[] {
    return this.running.filter(
      ({ kin, isWork }) => kin !== "started" || (scope === "worktree" && isWork),
    );
  }

  /** Finds what of the agent runs now. */
  private under(rows: readonly ProcessRow[]): void {
    const windows = process.platform === "win32";
    const now = Date.now();
    const { dir, servers = [] } = this.opts;
    const place: Place = { dir, windows };
    const byPid = new Map(rows.map((r) => [r.pid, r]));
    const children = Map.groupBy(rows, (r) => r.ppid);
    const own = this.agent();
    const spared = [...(this.opts.spared?.() ?? [])];
    const never = withDescendants(spared, rows);
    for (const pid of [process.pid, this.opts.server?.() ?? process.pid, ...spared])
      for (const p of withAncestors(pid, rows)) never.add(p);
    for (const { pid } of own) never.add(pid);

    const found = new Map<number, Seen>();
    const parents: Parent[] = [];
    const take = (row: ProcessRow, kin: Kin, isWork: boolean) => {
      const { pid, startedAt } = row;
      // Without its start nobody could make sure later that it is still the same one.
      if (startedAt === null || never.has(pid) || found.has(pid)) return;
      const name = `${programName(row) || "?"} (${pid})`;
      found.set(pid, { pid, startedAt, kin, isWork, name });
      if (kin === "agent" && !isTool(row)) this.names.add(programName(row));
      parents.push({ pid, from: startedAt, until: Infinity, kin, isWork });
    };
    const judge = (row: ProcessRow, parent: Parent) => {
      // Windows starts one beside every program without a window, and it ends with that.
      if (isPersons(row, place) || programName(row) === "conhost") return;
      if (parent.kin === "agent" && this.isAgent(row, own)) take(row, "agent", true);
      else if (parent.kin === "agent" && isToolServer(row, servers)) take(row, "server", true);
      else if (parent.kin === "server" && isPartOfServer(row, servers)) take(row, "server", true);
      else {
        // Behind something that can't be placed, only what names the worktree itself is.
        const isPlaced =
          (parent.isWork && parent.kin !== "server") || runsInside(place.dir, row, windows);
        take(row, "started", isPlaced && isWork(row, place));
      }
    };

    for (const { pid, startedAt, endedAt } of own) {
      const row = byPid.get(pid);
      if (row && endedAt === undefined && !isTool(row)) this.names.add(programName(row));
      // Windows leaves an orphan the pid of its parent. Elsewhere it gets a new parent at once, so
      // whatever names a process that has ended means another one.
      if (!windows && endedAt !== undefined) continue;
      const from = windows ? startedAt - CLOCK_SLACK_MS : 0;
      parents.push({ pid, from, until: endedAt ?? Infinity, kin: "agent", isWork: true });
    }
    for (const seen of this.past) {
      const row = byPid.get(seen.pid);
      if (row && isSameStart(row.startedAt, seen.startedAt)) {
        take(row, seen.kin, seen.isWork);
        continue;
      }
      // Its id may have been another's since, and that one's children aren't its.
      seen.goneBy ??= row?.startedAt ?? now;
      if (windows) parents.push({ ...seen, from: seen.startedAt, until: seen.goneBy });
    }
    if (windows) for (const row of this.orphans(rows, byPid, place)) take(row, "started", true);
    for (let parent = parents.pop(); parent; parent = parents.pop()) {
      for (const child of children.get(parent.pid) ?? []) {
        const at = child.startedAt;
        if (windows && (at === null || at < parent.from || at > parent.until)) continue;
        judge(child, parent);
      }
    }
    const isKnown = (seen: Seen) =>
      this.past.some((p) => p.pid === seen.pid && isSameStart(p.startedAt, seen.startedAt));
    this.running = [...found.values()];
    this.past.push(...this.running.filter((seen) => !isKnown(seen)));
  }

  /** The agent behind its launcher, or a helper that goes by the agent's own name. */
  private isAgent(row: ProcessRow, own: readonly AgentProcess[]): boolean {
    const behind = own.find((o) => o.pid === row.ppid)?.behind;
    const line = ` ${wordsOf(row.commandLine ?? "").join(" ")}`;
    if (behind && line.endsWith(` ${behind}`)) return true;
    const name = programName(row);
    return !isTool(row) && [...this.names].some((agent) => agent !== "" && name.startsWith(agent));
  }

  /** What runs from the worktree and lost its parent since the runner started (Windows). */
  private orphans(
    rows: readonly ProcessRow[],
    byPid: ReadonlyMap<number, ProcessRow>,
    place: Place,
  ): ProcessRow[] {
    const { since = RUNNER_STARTED_AT } = this.opts;
    const until = Math.max(...this.agent().map((own) => own.endedAt ?? Infinity));
    return rows.filter((row) => {
      const { startedAt } = row;
      if (startedAt === null || startedAt < since || startedAt > until) return false;
      const parent = byPid.get(row.ppid);
      const isOrphan = !parent || (parent.startedAt !== null && parent.startedAt > startedAt);
      return isOrphan && runsInside(place.dir, row, true) && isWork(row, place);
    });
  }
}

const names = (all: readonly Seen[]) => all.map((seen) => seen.name);
