import { existsSync } from "node:fs";
import type {
  AgentEvent,
  RunnerCommandOf,
  RunnerEvent,
  RunnerSessionInfo,
  SessionOptions,
} from "@codeden/contracts";
import {
  type ProviderRegistry,
  type ProviderSession,
  ProviderSessionError,
} from "@codeden/providers";
import { AfterStop } from "./after-stop";
import { AgentRecords } from "./agent-records";
import { CommandError } from "./errors";
import { createCheckpoint, nextCheckpointIndex } from "./git/checkpoints";
import { cwdMissing, isWorkTree } from "./git/exec";
import { hardenSessionOptions } from "./harden/sandbox";
import { hardenSessionTemp, releaseSessionTemp } from "./harden/session-temp";
import { expandEnvVars } from "./mcp/resolve-spec";
import { endOwn } from "./process/end";
import { notRunning, SessionAgent } from "./session-agent";
import { agentSessionOptions } from "./session-env";
import { isInside } from "./util/paths";
import { isManagedWorktreePath } from "./workspace/trash";

export { CommandError };

interface StopSession {
  reason?: "stopped" | "runner_exit";
  /** Without giving the agent a moment to end by itself. */
  force?: boolean;
}

interface Hosted {
  agent: SessionAgent;
  providerId: string;
  session: ProviderSession;
  state: RunnerSessionInfo["state"];
  rootThreadId: string | undefined;
  /** The last turn on the root thread. */
  rootTurnId?: string;
  checkpoints: boolean;
  /** Serializes checkpoint writes for this session. */
  checkpointChain: Promise<void>;
  /** Why the session is closing, reported with its exit event. */
  closeReason?: "stopped" | "runner_exit";
  /** Resolves when the session is over: its agent is gone, and that has been told. */
  over: Promise<void>;
  /** A running turn was interrupted by a drain: report it as a runner restart. */
  drainInterrupted: boolean;
  /** A root turn was running when the runner started closing the session. */
  turnCutOff: boolean;
  /** `compact` asked for a compaction: the next root turn to start is it (`kind: "compact"`). */
  compactPending?: boolean;
  /** The root turn compacting the conversation now, if one is. */
  compactTurnId?: string;
}

/** A steer during a compaction (the server answers the same when it knows first). */
const COMPACTING =
  "The conversation is being compacted, so there is no turn to steer. Send the message instead: it waits in the queue and goes once the compaction ends.";

/** A session that is told to start again while its agent ends waits this long for it. */
const RESTART_WAIT_MS = 10_000;

export interface SessionHostOptions {
  log?: (message: string) => void;
  /** CodeHarden: where a session's own temp folder is made when its worktree's is too long. */
  hardenTempRoot?: string;
  /** The CodeDen home, whose worktrees belong to their sessions; none do without it. */
  home?: string;
  /** Processes a stop never ends, with all they started: the person's terminals. */
  spared?: () => Iterable<number>;
  /** CodeDen's server, never ended either. */
  server?: () => number | undefined;
  /** How long an agent gets to end by itself (tests). */
  graceMs?: number;
}

/**
 * Owns live provider sessions on this runner and pumps their normalized events into the
 * journal (via `emit`). Sessions outlive server connections. Any number run concurrently.
 * When the cwd is a git work tree, the host writes turn checkpoints (§9): a baseline when
 * the session starts and one after every root-thread turn ends.
 */
export class SessionHost {
  private readonly sessions = new Map<string, Hosted>();
  /** Sessions a `start` is opening, until they are hosted. */
  private readonly opening = new Map<string, SessionAgent>();
  /** Agents that were told to stop, until nothing of them is left. */
  private readonly stopping = new Map<string, SessionAgent>();
  /** What stopped agents left. */
  private readonly after: AfterStop;
  private readonly records: AgentRecords | undefined;
  /** Another runner took this home over: its worktrees get no more checkpoints from here. */
  private checkpointsStopped = false;

  constructor(
    private readonly registry: ProviderRegistry,
    private readonly emit: (event: RunnerEvent) => void,
    private readonly opts: SessionHostOptions = {},
  ) {
    this.after = new AfterStop(emit, (agent) => this.isShared(agent), opts.log);
    this.records = opts.home === undefined ? undefined : new AgentRecords(opts.home, opts.log);
  }

  list(): RunnerSessionInfo[] {
    return [...this.sessions.entries()].map(([sessionId, h]) => ({
      sessionId,
      providerId: h.providerId,
      state: h.state,
      resumeToken: h.session.resumeToken() ?? null,
    }));
  }

  /** Every agent there is here: of sessions being opened, open, and being stopped. */
  private agents(): SessionAgent[] {
    const hosted = [...this.sessions.values()].map((h) => h.agent);
    return [...new Set([...this.opening.values(), ...hosted, ...this.stopping.values()])];
  }

  /** The processes of all agents here that still run. */
  agentPids(): number[] {
    return pidsOf(this.agents());
  }

  /** An agent for a session, which knows what ends with it (`process/belongs.ts`). */
  private agentFor({ sessionId, cwd, toolServers = [], ...options }: SessionOptions): SessionAgent {
    const { home, log, graceMs, spared, server } = this.opts;
    const env = { ...process.env, ...options.env };
    // As the provider does it. What it leaves out is only not recognised, and not ended.
    const expanded = (text: string) => expandEnvVars(text, env, new Set());
    const agent: SessionAgent = new SessionAgent(sessionId, cwd, {
      ...{ log, graceMs, server },
      isInWorktree: home !== undefined && isManagedWorktreePath(home, cwd),
      scope: () => (agent.isInWorktree && !this.isShared(agent) ? "worktree" : "agent"),
      servers: toolServers.map(({ command, args }) => ({
        command: expanded(command),
        args: args.map(expanded),
      })),
      changed: () => this.saveAgents(),
      // The same session's next agent too, which may have been started while this one was ended.
      spared: () => [...(spared?.() ?? []), ...pidsOf(this.agents().filter((a) => a !== agent))],
    });
    return agent;
  }

  private saveAgents(): void {
    this.records?.save(
      this.agents().map(({ cwd, isInWorktree, processes }) => ({
        ...{ cwd, isInWorktree },
        running: processes.running(),
      })),
    );
  }

  /** Whether another session works in this agent's folder, so what runs there may be its. */
  private isShared({ sessionId, cwd }: SessionAgent): boolean {
    return this.agents().some(
      (other) =>
        other.sessionId !== sessionId &&
        !other.isUnwanted &&
        (isInside(cwd, other.cwd) || isInside(other.cwd, cwd)),
    );
  }

  /** Number of sessions with a running turn. */
  get running(): number {
    return [...this.sessions.values()].filter((h) => h.state === "running").length;
  }

  /**
   * Open a provider session and host it. A session that is hosted, or still being opened by
   * an earlier start, is refused with `session_exists`: a second open would run the
   * conversation twice (one of them with an MCP token the server has retired).
   */
  async start(cmd: RunnerCommandOf<"session.start">): Promise<{ resumeToken: string | null }> {
    const last = this.sessions.get(cmd.sessionId);
    if (last?.state === "closing") await Promise.race([last.over, sleep(RESTART_WAIT_MS)]);
    if (this.sessions.has(cmd.sessionId) || this.opening.has(cmd.sessionId)) {
      throw new CommandError("session_exists", `Session ${cmd.sessionId} is already running`);
    }
    const adapter = this.registry.get(cmd.providerId);
    if (!adapter) {
      const available = this.registry.list().map((a) => a.id);
      throw new CommandError(
        "unknown_provider",
        `Provider ${cmd.providerId} is not available on this runner` +
          (available.length > 0 ? ` (available: ${available.join(", ")})` : ""),
      );
    }
    // A folder that isn't there (a host path sent to a sandbox, a removed worktree) is named as
    // such instead of failing later as a provider's `spawn ENOENT`.
    if (!existsSync(cmd.options.cwd)) throw cwdMissing(cmd.options.cwd);
    const agent = this.agentFor(cmd.options);
    this.opening.set(cmd.sessionId, agent);
    let hosted: Hosted;
    try {
      this.emit({ kind: "session.process", sessionId: cmd.sessionId, state: "starting" });
      let opened: ProviderSession;
      try {
        // CodeHarden: the session's own temp folder (`./harden/session-temp`).
        const own = hardenSessionTemp(this, cmd.options, {
          fallbackRoot: this.opts.hardenTempRoot,
        });
        opened = await adapter.openSession(
          agentSessionOptions(hardenSessionOptions(this, cmd.providerId, own)),
          agent.processes,
        );
      } catch (error) {
        releaseSessionTemp(this, cmd.sessionId);
        // It failed because its agent was ended.
        if (agent.isUnwanted) {
          this.emit(exited(cmd.sessionId, "stopped"));
          throw stopped(cmd.sessionId);
        }
        const message = error instanceof Error ? error.message : String(error);
        // How the provider classified it (a CLI too old, not signed in): the server keeps new
        // work off the provider instead of trying it again.
        const kind = error instanceof ProviderSessionError ? error.kind : undefined;
        this.emit({
          kind: "session.process",
          sessionId: cmd.sessionId,
          state: "crashed",
          error: { code: "open_failed", message, ...(kind ? { kind } : {}) },
        });
        throw new CommandError("open_failed", `Could not open the session: ${message}`);
      }
      const checkpoints = cmd.checkpoints !== false && (await isWorkTree(agent.cwd));
      hosted = {
        agent,
        over: Promise.resolve(),
        providerId: cmd.providerId,
        session: opened,
        state: "idle",
        rootThreadId: undefined,
        checkpoints,
        checkpointChain: Promise.resolve(),
        drainInterrupted: false,
        turnCutOff: false,
      };
      this.sessions.set(cmd.sessionId, hosted);
      this.stopping.delete(cmd.sessionId);
      agent.opened(opened);
    } finally {
      this.opening.delete(cmd.sessionId);
      agent.opened(this.sessions.get(cmd.sessionId)?.session);
    }
    if (agent.isUnwanted) {
      // Nothing is sent to it: the stop goes on with the session it has now.
      hosted.over = this.pump(cmd.sessionId, hosted);
      void this.stop(cmd.sessionId).catch(() => undefined);
      throw stopped(cmd.sessionId);
    }
    const { session, checkpoints } = hosted;
    if (checkpoints) this.checkpoint(cmd.sessionId, hosted, undefined, true);
    this.emit({ kind: "session.process", sessionId: cmd.sessionId, state: "ready" });
    hosted.over = this.pump(cmd.sessionId, hosted);
    if (cmd.input) {
      // The baseline must capture the tree before the first turn touches it.
      await hosted.checkpointChain;
      await session.send(cmd.input);
    }
    return { resumeToken: session.resumeToken() ?? null };
  }

  async send(cmd: RunnerCommandOf<"session.send">): Promise<void> {
    const hosted = await this.open(cmd.sessionId);
    await hosted.checkpointChain;
    // A message's turn is work, never a compaction.
    const compactPending = hosted.compactPending;
    hosted.compactPending = false;
    try {
      await hosted.session.send(cmd.input);
    } catch (error) {
      // The server queues the message behind the running turn instead of failing the session.
      if (error instanceof ProviderSessionError && error.code === "turn_running") {
        hosted.compactPending = compactPending;
        throw new CommandError("turn_running", error.message);
      }
      throw error;
    }
  }

  async steer(cmd: RunnerCommandOf<"session.steer">): Promise<void> {
    const hosted = this.get(cmd.sessionId);
    const { session } = hosted;
    if (!session.steer) throw new CommandError("unsupported", "This provider cannot steer turns");
    // A compaction has no conversation turn to fold a message into (Codex refuses outright).
    if (hosted.compactPending || hosted.compactTurnId) {
      throw new CommandError("compacting", COMPACTING);
    }
    try {
      await session.steer(cmd.input);
    } catch (error) {
      // The turn is over (or the provider ended it): the server sends the message as the next one.
      if (error instanceof ProviderSessionError && error.code === "no_turn") {
        throw new CommandError("no_turn", error.message);
      }
      throw error;
    }
  }

  async interrupt(sessionId: string): Promise<void> {
    await this.get(sessionId).agent.interrupt();
  }

  /**
   * Compact the conversation now, as a turn of its own (`capabilities.compact`). The turn it
   * starts goes out marked `kind: "compact"`, whichever provider runs it.
   */
  async compact(sessionId: string): Promise<void> {
    const hosted = await this.open(sessionId);
    if (!hosted.session.compact) {
      throw new CommandError("unsupported", "This provider cannot compact a conversation");
    }
    await hosted.checkpointChain;
    hosted.compactPending = true;
    try {
      await hosted.session.compact();
    } catch (error) {
      // As for a message: the server tells the user a turn is running. Refused before it
      // started, so the next turn isn't the compaction.
      if (error instanceof ProviderSessionError && error.code === "turn_running") {
        hosted.compactPending = false;
        throw new CommandError("turn_running", error.message);
      }
      // After any other failure the provider may have started (and ended) its turn already:
      // once the pump has seen what it emitted, that turn has taken the mark. No compaction is
      // coming, so a turn the provider starts on its own later is work, and can be steered.
      await pumped();
      hosted.compactPending = false;
      throw error;
    }
  }

  /**
   * Model/effort for the next turn, the autonomy level and plan mode, when the provider can
   * change them live. Checks every requested setting before applying any.
   */
  async configure(cmd: RunnerCommandOf<"session.configure">): Promise<void> {
    const { session } = this.get(cmd.sessionId);
    const change: { model?: string | null; effort?: typeof cmd.effort; speed?: typeof cmd.speed } =
      {};
    if (cmd.model !== undefined) change.model = cmd.model;
    if (cmd.effort !== undefined) change.effort = cmd.effort;
    if (cmd.speed !== undefined) change.speed = cmd.speed;
    const turnSettings = Object.keys(change).length > 0;
    if (turnSettings && !session.configure) {
      throw new CommandError("unsupported", "This provider cannot change turn settings live");
    }
    if (cmd.autonomy !== undefined && !session.setAutonomy) {
      throw new CommandError("unsupported", "This provider cannot change autonomy live");
    }
    if (cmd.planMode !== undefined && !session.setPlanMode) {
      throw new CommandError("unsupported", "This provider has no plan mode");
    }
    if (turnSettings) await session.configure?.(change);
    if (cmd.autonomy !== undefined) await session.setAutonomy?.(cmd.autonomy);
    if (cmd.planMode !== undefined) await session.setPlanMode?.(cmd.planMode);
  }

  async respond(cmd: RunnerCommandOf<"session.respond">): Promise<void> {
    try {
      await this.get(cmd.sessionId).session.respond(cmd.requestId, cmd.response);
    } catch (error) {
      // An answer the asker can't take (a form's "five" for a number): the request stays open
      // and the message says what fits.
      if (error instanceof ProviderSessionError && error.code === "invalid_answer") {
        throw new CommandError("invalid_answer", error.message);
      }
      throw error;
    }
  }

  /**
   * Close a session, also one that is still being opened. Resolves once its agent is gone, and
   * refuses with `still_running` when it isn't (`SessionAgent.stop`). A program it started that
   * should have ended and may still run is told in the transcript, and looked for again.
   */
  async stop(
    sessionId: string,
    { reason = "stopped", force = false }: StopSession = {},
  ): Promise<void> {
    const hosted = this.sessions.get(sessionId);
    const agent = hosted?.agent ?? this.opening.get(sessionId) ?? this.stopping.get(sessionId);
    if (!agent) throw notRunning(sessionId);
    if (hosted) {
      if (hosted.state === "running" && reason === "runner_exit") hosted.turnCutOff = true;
      hosted.closeReason ??= reason;
      hosted.state = "closing";
    }
    this.stopping.set(sessionId, agent);
    const remains = await agent.stop({ force });
    if (this.stopping.get(sessionId) === agent) this.stopping.delete(sessionId);
    // The session of this agent, never the one that a message started again meanwhile.
    const now = this.sessions.get(sessionId);
    const own = hosted ?? (now?.agent === agent ? now : undefined);
    this.after.stopped(agent, remains, own, own?.closeReason === "runner_exit");
    if (!force) await own?.over;
  }

  /**
   * Another runner took this home over (#615), and may run the same sessions in the same worktrees.
   * Write no more checkpoints, including any still queued, and no records: they are that one's.
   */
  handOver(): void {
    this.checkpointsStopped = true;
    this.records?.stop();
  }

  /** Close every session because the runner goes away. The same ends as with any other stop. */
  async closeAll({ force = false }: { force?: boolean } = {}): Promise<void> {
    // Told all at once, so none keeps what another left in the worktree they share.
    for (const hosted of this.sessions.values()) hosted.agent.isUnwanted = true;
    await Promise.all(
      [...this.sessions.keys()].map((id) =>
        this.stop(id, { reason: "runner_exit", force }).catch(() => undefined),
      ),
    );
    await this.after.cleared();
  }

  /** End every agent's process right now: another runner may be starting the same sessions. */
  async endAgentsNow(): Promise<void> {
    await endOwn(this.agentPids());
  }

  /**
   * Let running turns finish (up to `timeoutMs`), interrupt whatever is still running,
   * and wait for pending checkpoints. Sessions stay open (resumable) until `closeAll`.
   */
  async drain(timeoutMs: number): Promise<void> {
    const deadline = Date.now() + timeoutMs;
    while (this.running > 0 && Date.now() < deadline) await sleep(100);
    const stuck = [...this.sessions.values()].filter((h) => h.state === "running");
    for (const h of stuck) h.drainInterrupted = true;
    await Promise.all(stuck.map((h) => h.agent.interrupt().catch(() => undefined)));
    const settle = Date.now() + 5_000;
    while (this.running > 0 && Date.now() < settle) await sleep(50);
    await Promise.all([...this.sessions.values()].map((h) => h.checkpointChain));
  }

  /**
   * Wait until every pending checkpoint of a session has been written, including any queued
   * while waiting (tests, drain, `checkpoint.list` with `settled`). A session this runner
   * doesn't host has none pending.
   */
  async settled(sessionId: string): Promise<void> {
    for (;;) {
      const chain = this.sessions.get(sessionId)?.checkpointChain;
      if (!chain) return;
      await chain;
      if (this.sessions.get(sessionId)?.checkpointChain === chain) return;
    }
  }

  private get(sessionId: string): Hosted {
    const hosted = this.sessions.get(sessionId);
    if (!hosted) throw notRunning(sessionId);
    return hosted;
  }

  /**
   * A session that takes work. One that is ending answers that it isn't running only after its end
   * was told: whoever asked starts it anew then, and nothing of the old one comes after that.
   */
  private async open(sessionId: string): Promise<Hosted> {
    const hosted = this.get(sessionId);
    if (hosted.state !== "closing") return hosted;
    await Promise.race([hosted.over, sleep(RESTART_WAIT_MS)]);
    throw notRunning(sessionId);
  }

  /**
   * Queue a checkpoint. The baseline (index 0) is only written when the session has none
   * yet, so a resumed session continues its numbering.
   */
  private checkpoint(sessionId: string, hosted: Hosted, turnId?: string, baseline = false): void {
    hosted.checkpointChain = hosted.checkpointChain.then(async () => {
      if (this.checkpointsStopped) return;
      try {
        const index = await nextCheckpointIndex(hosted.agent.cwd, sessionId);
        if (baseline && index > 0) return;
        const cp = await createCheckpoint(hosted.agent.cwd, sessionId, index, turnId);
        this.emit({
          kind: "checkpoint.created",
          sessionId,
          index: cp.index,
          ref: cp.ref,
          commit: cp.commit,
          ...(turnId ? { turnId } : {}),
        });
      } catch (error) {
        this.opts.log?.(`checkpoint failed for ${sessionId}: ${(error as Error).message}`);
      }
    });
  }

  private async pump(sessionId: string, hosted: Hosted): Promise<void> {
    try {
      for await (const raw of hosted.session.events) {
        const event = this.rewrite(hosted, raw);
        // Track first: a turn's end queues its checkpoint before the server hears the turn
        // ended, so anything it asks after that (`settled`) waits for that checkpoint.
        this.track(sessionId, hosted, event);
        this.emit({ kind: "agent", sessionId, event });
      }
      await hosted.checkpointChain;
      // Its events end before its agent does, and only then is it over. A runner that goes away
      // tells at once: the session goes on elsewhere, and nobody would hear it later.
      if (hosted.closeReason !== "runner_exit") await hosted.agent.processes.gone();
      this.emit({
        ...exited(sessionId, hosted.closeReason ?? "ended"),
        ...(hosted.closeReason === "runner_exit"
          ? { interruptedTurn: hosted.turnCutOff || hosted.drainInterrupted }
          : {}),
      });
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      hosted.state = "closing";
      const remains = await hosted.agent.stop().catch(() => undefined);
      if (remains) this.after.stopped(hosted.agent, remains, hosted, false);
      this.emit({
        kind: "session.process",
        sessionId,
        state: "crashed",
        error: { code: "provider_crashed", message },
      });
    } finally {
      if (this.sessions.get(sessionId) === hosted) {
        this.sessions.delete(sessionId);
        // CodeHarden: before the same session can open again, whose folder has the same key.
        releaseSessionTemp(this, sessionId);
      }
    }
  }

  /**
   * A drain-interrupted root turn is reported as cut off by a runner restart, and the root turn
   * a compaction starts is marked as one.
   */
  private rewrite(hosted: Hosted, event: AgentEvent): AgentEvent {
    if (
      hosted.compactPending &&
      event.type === "turn.started" &&
      event.threadId === hosted.rootThreadId
    ) {
      hosted.compactPending = false;
      hosted.compactTurnId = event.turnId;
      return { ...event, kind: "compact" };
    }
    if (
      (hosted.drainInterrupted || hosted.turnCutOff) &&
      event.type === "turn.interrupted" &&
      event.threadId === hosted.rootThreadId
    ) {
      return { ...event, reason: "runner_restart" };
    }
    return event;
  }

  private track(sessionId: string, hosted: Hosted, event: AgentEvent): void {
    if (event.type === "thread.started" && !event.thread.parentThreadId) {
      hosted.rootThreadId = event.thread.id;
    }
    hosted.agent.heard(event);
    const onRoot = "threadId" in event && event.threadId === hosted.rootThreadId;
    if (!onRoot) return;
    if (event.type === "turn.started") hosted.rootTurnId = event.turnId;
    if (event.type === "turn.started" && hosted.state !== "closing") hosted.state = "running";
    if (
      event.type === "turn.completed" ||
      event.type === "turn.failed" ||
      event.type === "turn.interrupted"
    ) {
      if (hosted.state !== "closing") hosted.state = "idle";
      if (hosted.compactTurnId === event.turnId) hosted.compactTurnId = undefined;
      if (hosted.checkpoints) this.checkpoint(sessionId, hosted, event.turnId);
    }
  }
}

const pidsOf = (agents: readonly SessionAgent[]) =>
  agents.flatMap((agent) => agent.processes.running().map((own) => own.pid));

const stopped = (sessionId: string) =>
  new CommandError("stopped", `Session ${sessionId} was stopped while it opened`);

function exited(sessionId: string, reason: "stopped" | "ended" | "runner_exit") {
  const kind = "session.process" as const;
  return { kind, sessionId, state: "exited" as const, exitCode: 0, reason };
}

function sleep(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, ms));
}

/**
 * Resolves once the pending microtasks have run, so a session's pump has handled every event
 * its provider had already emitted (the pump's loop never waits on anything else).
 */
function pumped(): Promise<void> {
  return new Promise((r) => setImmediate(r));
}
