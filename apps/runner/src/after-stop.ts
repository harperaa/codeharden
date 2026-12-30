import { setTimeout as delay } from "node:timers/promises";
import type { AgentEvent, RunnerEvent } from "@codeden/contracts";
import { CLEAR, type Remains } from "./process/agent-tree";
import type { SessionAgent } from "./session-agent";

/** `NoticeItem.code` of the notice about what a stopped agent may have left running. */
const LEFT_RUNNING = "left_running";
/** Named in one sentence; the rest are counted. */
const NAMED = 5;
/** A command is recognised by its beginning. */
const COMMAND_LENGTH = 120;
/** When to look again for programs that should have ended. */
const LOOK_AGAIN_MS = [5_000, 30_000, 120_000];

function listed(all: readonly string[]): string {
  const named = all.slice(0, NAMED);
  const more = all.length > NAMED ? [`${all.length - NAMED} more`] : [];
  return new Intl.ListFormat("en", { style: "long" }).format([...named, ...more]);
}

function inShort(command: string): string {
  const line = command.trim().split(/\r?\n/)[0] ?? "";
  const cut = line.length > COMMAND_LENGTH ? `${line.slice(0, COMMAND_LENGTH)}…` : line;
  return `\`${cut.replaceAll("`", "'")}\``;
}

/** What is true after a stop that couldn't end, find or name everything it should have. */
function leftNotice({ commands, programs, isUnsure }: Remains): string {
  const said = ["The agent was stopped."];
  if (commands.length > 0) said.push(`${listed(commands.map(inShort))} may still be running.`);
  if (programs.length > 0) {
    const many = programs.length === 1 ? "One program" : `${programs.length} programs`;
    said.push(`${many} it started may still run: ${listed(programs)}. CodeDen looks again.`);
  } else if (isUnsure)
    said.push("CodeDen couldn't look for what it left running, so a program may still run.");
  return said.join(" ");
}

type Tell = (level: "warning" | "info", message: string) => void;

/** Where a session's transcript takes a notice: its last turn. */
export interface Told {
  rootThreadId?: string | undefined;
  rootTurnId?: string | undefined;
}

/**
 * What comes after a stop: ending what an agent left in a worktree once nobody works there any
 * more, and, when something that should have ended may still run, saying so in the transcript and
 * looking again.
 */
export class AfterStop {
  /** Agents that stopped in a worktree another session still worked in, which kept their programs. */
  private readonly kept = new Set<SessionAgent>();
  private clearing: Promise<unknown> = Promise.resolve();
  /** Outcomes that were dealt with: everyone who asked for one stop hears the same. */
  private readonly known = new WeakSet<Remains>();

  constructor(
    private readonly emit: (event: RunnerEvent) => void,
    private readonly isShared: (agent: SessionAgent) => boolean,
    private readonly log: (message: string) => void = () => {},
  ) {}

  /** An agent has stopped. `isLast`: the runner goes away too, so nothing is looked at again. */
  stopped(agent: SessionAgent, remains: Remains, told: Told | undefined, isLast: boolean): void {
    if (this.known.has(remains)) return;
    this.known.add(remains);
    if (agent.isInWorktree && this.isShared(agent)) this.kept.add(agent);
    else {
      const here = [...this.kept].filter((other) => other.cwd === agent.cwd);
      for (const other of here) this.kept.delete(other);
      this.clearing = Promise.all([this.clearing, ...here.map((other) => other.endRest())]);
    }
    const { commands, programs, isUnsure } = remains;
    if (commands.length === 0 && programs.length === 0 && !isUnsure) return;
    this.log(`${agent.sessionId}: ${leftNotice(remains)}`);
    const tell = this.notice(agent.sessionId, told);
    tell("warning", leftNotice(remains));
    if (!isLast && (programs.length > 0 || isUnsure)) void this.lookAgain(agent, commands, tell);
  }

  /** Resolves once what was kept for other sessions, and isn't any more, has been ended. */
  async cleared(): Promise<void> {
    await this.clearing;
  }

  /** One notice in the transcript, which can be said anew. */
  private notice(sessionId: string, told: Told | undefined): Tell {
    const { rootThreadId: threadId, rootTurnId: turnId } = told ?? {};
    const id = `left-running-${Date.now().toString(36)}`;
    return (level, message) => {
      if (!threadId || !turnId) return;
      const about = { id, kind: "notice", status: "completed", code: LEFT_RUNNING } as const;
      const item = { ...about, level, message };
      const event: AgentEvent = { type: "item.completed", threadId, turnId, item };
      this.emit({ kind: "agent", sessionId, event });
    };
  }

  /** Takes back what was said about programs once they are gone. A command nobody can look for. */
  private async lookAgain(agent: SessionAgent, commands: string[], tell: Tell): Promise<void> {
    for (const ms of LOOK_AGAIN_MS) {
      await delay(ms, undefined, { ref: false });
      const now = await agent.endRest();
      if (now.agent || now.programs.length > 0 || now.isUnsure) continue;
      if (commands.length > 0) tell("warning", leftNotice({ ...CLEAR, commands }));
      else tell("info", "The agent was stopped, and what it had left running has ended too.");
      return;
    }
  }
}
