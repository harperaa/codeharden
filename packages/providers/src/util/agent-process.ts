import type { ChildProcess } from "node:child_process";

/** A process a provider started for a session. */
export interface AgentProcess {
  readonly pid: number;
  /** When it was started (ms since the epoch), a moment after the fact. */
  readonly startedAt: number;
  /** When the system reported its end; undefined while it runs. */
  readonly endedAt?: number;
  /**
   * For a launcher (`node codex.js app-server`): the arguments it hands on, which tell the agent
   * behind it (`codex.exe app-server`).
   */
  readonly behind?: string;
}

/** Words of a command line, without the quotes that differ from one program to the next. */
export const wordsOf = (line: string): string[] =>
  line
    .replace(/["'^\s]+/g, " ")
    .trim()
    .split(" ");

/** What a launcher hands on: everything after its script. */
function handedOn(args: readonly string[]): string | undefined {
  const words = wordsOf(args.join(" "));
  const script = words.findIndex((word) => /\.([cm]?js|cmd|bat|ps1|sh)$/i.test(word));
  return script < 0 ? undefined : words.slice(script + 1).join(" ") || undefined;
}

/**
 * How long a session's own `close()` waits before it ends a process that doesn't end by itself, with
 * everything it started. Whoever hosts the session (the runner) ends the agent long before that, and
 * decides what goes with it; this is for a session nobody hosts any more.
 */
export const CLOSE_KILL_MS = 20_000;

/**
 * The processes of one session, followed from the moment each is started. Whoever opens the
 * session hands this to the provider (`ProviderAdapter.openSession`), so they know the agent's
 * process also while the session is still being opened, and after it was closed. A process is gone
 * when the system says so (its `exit` event), never because a session's events ended or because
 * nobody could find it.
 */
export class AgentProcesses {
  private readonly started: AgentProcess[] = [];
  private readonly waiting = new Set<() => void>();

  /** `changed`: called whenever one was started or has ended. */
  constructor(private readonly changed: () => void = () => {}) {}

  /** Follow a process right after it was started. One that couldn't start never was. */
  watch(child: ChildProcess): void {
    if (child.pid === undefined) return;
    const own: { -readonly [K in keyof AgentProcess]: AgentProcess[K] } = {
      pid: child.pid,
      startedAt: Date.now(),
      behind: handedOn(child.spawnargs.slice(1)),
    };
    this.started.push(own);
    this.changed();
    const ended = () => {
      own.endedAt ??= Date.now();
      this.changed();
      if (this.running().length === 0) for (const done of [...this.waiting]) done();
    };
    if (child.exitCode !== null || child.signalCode !== null) ended();
    else child.once("exit", ended);
  }

  /** Every one there was, those that have ended included: what they started may still run. */
  all(): readonly AgentProcess[] {
    return this.started;
  }

  running(): AgentProcess[] {
    return this.started.filter((own) => own.endedAt === undefined);
  }

  /** Whether all of them are gone, within this time; without one, whenever they are. */
  gone(withinMs?: number): Promise<boolean> {
    if (this.running().length === 0) return Promise.resolve(true);
    return new Promise((resolve) => {
      const settle = (isGone: boolean) => {
        clearTimeout(timer);
        this.waiting.delete(done);
        resolve(isGone);
      };
      const done = () => settle(true);
      const timer =
        withinMs === undefined
          ? undefined
          : setTimeout(() => settle(this.running().length === 0), withinMs);
      this.waiting.add(done);
    });
  }
}
