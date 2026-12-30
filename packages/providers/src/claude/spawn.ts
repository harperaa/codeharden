import { type ChildProcess, spawn } from "node:child_process";
import type { Socket } from "node:net";
import type { SpawnedProcess, SpawnOptions } from "@anthropic-ai/claude-agent-sdk";

/** How long the end of a process waits for the rest of what it wrote to stderr, as in the SDK. */
const STDERR_GRACE_MS = 200;

type Listener = (...args: never[]) => void;

/**
 * Starts Claude Code for the SDK (`Options.spawnClaudeCodeProcess`), which otherwise does it itself
 * and tells nobody the pid, nor when the process is really gone. Everything else is as the SDK does
 * it: its command, arguments, folder, environment and abort signal, three pipes, and no console
 * window. Reading stderr is up to us then, and so is telling the SDK of the end only once stderr
 * has been read. What still holds it, a process the agent left, gets a moment and no more; after
 * that it is read for nobody, never closed, because closing it would end that process.
 */
export function spawnClaude(
  { command, args, cwd, env, signal }: SpawnOptions,
  on: { started: (child: ChildProcess) => void; stderr: (data: string) => void },
): SpawnedProcess {
  const child = spawn(command, args, {
    cwd,
    env,
    signal,
    stdio: ["pipe", "pipe", "pipe"],
    windowsHide: true,
  });
  on.started(child);
  child.stderr.setEncoding("utf8").on("data", on.stderr);
  child.stderr.on("error", () => {});

  const told = new Set<Listener>();
  let isOver = false;
  const over = () => {
    if (isOver) return;
    isOver = true;
    child.stderr.off("data", on.stderr).resume();
    // The pipe of a child is a socket, which Node's types don't say.
    (child.stderr as Partial<Socket>).unref?.();
    for (const listener of [...told]) listener(...([child.exitCode, child.signalCode] as never[]));
  };
  child.once("exit", () => {
    if (child.stderr.closed) over();
    else setTimeout(over, STDERR_GRACE_MS);
  });
  child.stderr.once("close", () => {
    if (child.exitCode !== null || child.signalCode !== null) over();
  });

  const once = new Map<Listener, Listener>();
  const process: SpawnedProcess = {
    stdin: child.stdin,
    stdout: child.stdout,
    get killed() {
      return child.killed;
    },
    get exitCode() {
      return child.exitCode;
    },
    get signalCode() {
      return child.signalCode;
    },
    kill: (how) => child.kill(how),
    on: (event: "exit" | "error", listener: Listener) => {
      if (event === "exit") told.add(listener);
      else child.on(event, listener as (error: Error) => void);
    },
    once: (event: "exit" | "error", listener: Listener) => {
      if (event === "error") {
        child.once(event, listener as (error: Error) => void);
        return;
      }
      const only: Listener = (...given) => {
        told.delete(only);
        listener(...given);
      };
      once.set(listener, only);
      told.add(only);
    },
    off: (event: "exit" | "error", listener: Listener) => {
      if (event === "error") child.off(event, listener as (error: Error) => void);
      else {
        told.delete(listener);
        told.delete(once.get(listener) ?? listener);
      }
    },
  };
  return process;
}
