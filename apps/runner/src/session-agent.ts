import { setTimeout as delay } from "node:timers/promises";
import type { AgentEvent } from "@codeden/contracts";
import { AgentProcesses, type ProviderSession } from "@codeden/providers";
import { CommandError } from "./errors";
import { endAgent, GRACE_MS } from "./process/agent-process";
import { AgentTree, CLEAR, type Remains } from "./process/agent-tree";
import type { Scope, ToolServer } from "./process/belongs";
import { endOwn } from "./process/end";

export const notRunning = (sessionId: string) =>
  new CommandError("unknown_session", `Session ${sessionId} is not running`);
const stillRunning = (sessionId: string) =>
  new CommandError("still_running", `The agent of session ${sessionId} still runs`);

/** How long looking again for what a stopped agent left may take. */
const AGAIN_MS = 10_000;

interface SessionAgentOptions {
  log?: ((message: string) => void) | undefined;
  /** How long an agent gets to end by itself (tests); default `GRACE_MS`. */
  graceMs?: number | undefined;
  /** What ends with this agent (`belongs.ts`), decided once it is gone. */
  scope: () => Scope;
  /** It has a worktree of its own, so what it started is looked at before it ends. */
  isInWorktree: boolean;
  /** The MCP servers it is told to start for its session. */
  servers: readonly ToolServer[];
  /** Called whenever a process of it starts or ends. */
  changed: () => void;
  /** Never ended, with all they started: other sessions' agents and the person's terminals. */
  spared: () => Iterable<number>;
  /** CodeDen's server. */
  server?: (() => number | undefined) | undefined;
}

/**
 * One session's agent on this runner, known from before its process is started until the system
 * says that it is gone, whatever becomes of the session meanwhile: still opening, open, or closed
 * with an agent that goes on. All who stop it share one stop.
 */
export class SessionAgent {
  readonly processes: AgentProcesses;
  /** The commands it runs right now, by item, and the turns, by thread: as far as it has said. */
  private readonly commands = new Map<string, { text: string; threadId: string }>();
  private readonly turns = new Set<string>();
  /** What it was running when its turn was last interrupted. */
  private interrupted: string[] = [];
  /** Resolves the wait for all of them to be over. */
  private quiet = () => {};
  private readonly tree: AgentTree;
  private session: ProviderSession | undefined;
  /** Whether it has a worktree of its own. */
  readonly isInWorktree: boolean;
  /** It was told to stop, so a session that is still being opened is closed as soon as it is. */
  isUnwanted = false;
  private ending: Promise<Remains> | undefined;
  /** Ends the wait for the agent to end by itself. */
  private hurry = () => {};
  private readonly hurried = new Promise<void>((resolve) => {
    this.hurry = resolve;
  });
  private settle = () => {};
  /** Resolves once the session is open, or couldn't be opened. */
  private readonly settled = new Promise<void>((resolve) => {
    this.settle = resolve;
  });

  constructor(
    readonly sessionId: string,
    readonly cwd: string,
    private readonly opts: SessionAgentOptions,
  ) {
    const { log, servers, spared, server, isInWorktree } = opts;
    this.isInWorktree = isInWorktree;
    this.processes = new AgentProcesses(opts.changed);
    this.tree = new AgentTree(() => this.processes.all(), {
      ...{ dir: cwd, log, servers, spared, server },
    });
  }

  /** The session is open, or (without one) never will be. */
  opened(session?: ProviderSession): void {
    this.session = session;
    this.settle();
  }

  /** Follows which turns and commands are running, from its events. */
  heard(event: AgentEvent): void {
    const { commands, turns } = this;
    switch (event.type) {
      case "item.started":
      case "item.updated":
      case "item.completed": {
        const { item, threadId } = event;
        if (item.kind !== "tool_call" || item.toolKind !== "command") return;
        if (event.type !== "item.completed" && item.status === "in_progress") {
          if (!commands.has(item.id)) this.interrupted = [];
          commands.set(item.id, { text: item.command, threadId });
        } else commands.delete(item.id);
        break;
      }
      case "turn.started":
        turns.add(event.threadId);
        return;
      case "turn.completed":
      case "turn.failed":
      case "turn.interrupted":
        if (event.type === "turn.completed") this.interrupted = [];
        turns.delete(event.threadId);
        for (const [id, { threadId }] of commands)
          if (threadId === event.threadId) commands.delete(id);
    }
    if (this.isQuiet) this.quiet();
  }

  private get isQuiet(): boolean {
    return this.turns.size === 0 && this.commands.size === 0;
  }

  private running(): string[] {
    return [...this.commands.values()].map(({ text }) => text);
  }

  /** Interrupts the turn, the provider's own way. */
  async interrupt(): Promise<void> {
    if (this.commands.size > 0) this.interrupted = this.running();
    await this.session?.interrupt();
  }

  /** Interrupts what runs and resolves once the agent has said that all of it is over. */
  private async interruptAll(): Promise<void> {
    if (this.isQuiet || !this.session) return;
    const over = new Promise<void>((resolve) => {
      this.quiet = resolve;
    });
    // What it answers doesn't matter, only what it says about the turn.
    this.interrupt().catch(() => undefined);
    await over;
  }

  /**
   * Resolves once the agent is gone, with what it left that should have ended too, and refuses with
   * `still_running` when the agent isn't gone; asking again tries again. It gets a moment to end by
   * itself, and is ended after that; `force` skips the moment, also for a stop under way.
   */
  async stop({ force = false }: { force?: boolean } = {}): Promise<Remains> {
    this.isUnwanted = true;
    if (force) this.hurry();
    this.ending ??= this.end().finally(() => {
      this.ending = undefined;
    });
    const remains = await this.ending;
    if (remains.agent) throw stillRunning(this.sessionId);
    return remains;
  }

  /** Looks again for what it started, now that it is gone, and ends what the scope says. */
  endRest(): Promise<Remains> {
    return this.tree.end(this.opts.scope(), AGAIN_MS);
  }

  private async end(): Promise<Remains> {
    const { processes, tree, hurried: hurry } = this;
    const { graceMs = GRACE_MS, scope, servers } = this.opts;
    const opened = this.settled.then(() => true);
    // Still opening: it has no work yet. One that takes too long has its agent ended, which also
    // ends the opening.
    if (!(await Promise.race([opened, hurry.then(() => false), delay(graceMs, false)]))) {
      await tree.look();
      await endOwn(processes.running().map((own) => own.pid));
      if (!(await Promise.race([opened, delay(GRACE_MS, false)])))
        return { ...CLEAR, agent: true, isUnsure: true };
    }
    return endAgent({
      ...{ processes, tree, hurry, graceMs, scope },
      // Windows tells whose an MCP server was also afterwards.
      isLooking: this.isInWorktree || (servers.length > 0 && process.platform !== "win32"),
      interrupt: () => this.interruptAll(),
      commands: () => this.running(),
      interrupted: () => this.interrupted,
      close: async () => this.session?.close(),
    });
  }
}
