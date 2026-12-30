import { setTimeout as delay } from "node:timers/promises";
import type { AgentProcesses } from "@codeden/providers";
import { type AgentTree, CLEAR, type Remains } from "./agent-tree";
import type { Scope } from "./belongs";
import { endOwn } from "./end";

/** An agent whose turn is interrupted gets this long to end what it is running. */
const INTERRUPT_MS = 2_000;
/** An agent that is told to stop gets this long to end by itself: it may have things to save. */
export const GRACE_MS = 4_000;
/** With `force`, each of the two gets no more than this: an agent that answers needs far less. */
const FORCED_MS = 500;
/** One that was ended gets this long until the system says that it is gone. */
const ENDED_MS = 2_000;
/** What it started is looked at first; a slow computer doesn't hold up the stop for longer. */
const LOOK_MS = 3_000;
/** Whoever asked for the stop hears within this: the server waits 15 s for an answer. */
const ANSWER_MS = 13_000;
/** What it started gets at least and at most this long of it. */
const TREE_MS = { least: 2_000, most: 8_000 };

export interface Ending {
  processes: AgentProcesses;
  tree: AgentTree;
  /**
   * Interrupts the running turn the provider's own way. Resolves once the agent has said that the
   * turn and its commands are over; an agent that doesn't answer may never do so.
   */
  interrupt: () => Promise<void>;
  /** The commands it hasn't said are over. */
  commands: () => string[];
  /** Those it was running when its turn was last interrupted, whatever was said about them since. */
  interrupted: () => string[];
  /** What ends with the agent (`belongs.ts`), asked once it is gone. */
  scope: () => Scope;
  /** Whether what it started has to be looked at before it ends. */
  isLooking: boolean;
  /** Closes the session, which asks the agent to end. */
  close: () => Promise<void>;
  /** Resolves when it shall end by force: `FORCED_MS` is all it gets from then on. */
  hurry: Promise<void>;
  graceMs?: number | undefined;
}

/**
 * Ends a session's agent: politely, and then not. Its turn is interrupted first, so that it ends the
 * command it is running itself: nobody else knows which that is. Then what goes with it is ended.
 * The agent is gone only by the system's word (`AgentProcesses`).
 */
export async function endAgent(ending: Ending): Promise<Remains> {
  const { processes, tree } = ending;
  const began = Date.now();
  const soon = (ms: number) => delay(ms, undefined, { ref: false });
  const look = () => Promise.race([tree.look(), soon(LOOK_MS)]);
  const isKnown = processes.all().length > 0;
  // Before it ends, while nothing is cut off from it.
  const isLooking = isKnown && ending.isLooking;
  await Promise.all([
    isLooking ? look() : undefined,
    Promise.race([
      ending.interrupt(),
      soon(INTERRUPT_MS),
      ending.hurry.then(() => soon(FORCED_MS)),
    ]),
  ]);
  let commands = ending.commands();
  void ending.close().catch(() => undefined);
  let isGone = await Promise.race([
    processes.gone(ending.graceMs ?? GRACE_MS),
    ending.hurry.then(() => processes.gone(FORCED_MS)),
  ]);
  if (!isGone) {
    // Whatever it said about its commands, it may not have got round to ending them.
    commands = [...new Set([...commands, ...ending.interrupted()])];
    // Also for the agent behind a launcher, which doesn't end with it. Where looking is slow, once
    // is enough: Windows still tells afterwards what was started since.
    if (!isLooking || process.platform !== "win32") await look();
    await endOwn(processes.running().map((own) => own.pid));
    isGone = await processes.gone(ENDED_MS);
  }
  if (!isGone) return { ...CLEAR, agent: true, commands, isUnsure: true };
  if (!isKnown) return { ...CLEAR, commands };
  const left = ANSWER_MS - (Date.now() - began);
  const scope = ending.scope();
  const remains = await tree.end(scope, Math.min(Math.max(left, TREE_MS.least), TREE_MS.most));
  // In a worktree the command ended with everything else, unless something of it can't be placed.
  const mayRun = scope === "agent" || remains.isUnsure || tree.hasUnplaced;
  return { ...remains, commands: mayRun ? commands : [] };
}
