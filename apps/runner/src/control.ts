import { rmSync } from "node:fs";
import { dirname } from "node:path";
import {
  CODEDEN_VERSION,
  RUNNER_PROTOCOL_VERSION,
  type RunnerLock,
  RunnerToServerMessage,
} from "@codeden/contracts";
import WebSocket from "ws";
import { readAgentRecords } from "./agent-records";
import { isLockOwner, readLock } from "./lock";
import { endThenList } from "./process/end";
import { endRunner } from "./process/end-runner";
import { isAlive, waitForExit } from "./process/tree";

/**
 * Ask a runner to shut down over its protocol (`hello` + `runner.shutdown`), so it closes
 * sessions and kills its process trees itself. Resolves true when the request was accepted.
 */
export function requestShutdown(lock: RunnerLock, timeoutMs = 5_000): Promise<boolean> {
  return new Promise((resolve) => {
    const ws = new WebSocket(`ws://127.0.0.1:${lock.port}/runner`, {
      headers: { authorization: `Bearer ${lock.token}` },
    });
    const done = (ok: boolean) => {
      clearTimeout(timer);
      ws.removeAllListeners();
      ws.on("error", () => undefined);
      ws.terminate();
      resolve(ok);
    };
    const timer = setTimeout(() => done(false), timeoutMs);
    ws.on("open", () => {
      ws.send(
        JSON.stringify({
          type: "hello",
          protocolVersion: RUNNER_PROTOCOL_VERSION,
          serverVersion: CODEDEN_VERSION,
        }),
      );
    });
    ws.on("message", (data) => {
      const parsed = RunnerToServerMessage.safeParse(JSON.parse(data.toString()));
      if (!parsed.success) return;
      const msg = parsed.data;
      if (msg.type === "welcome") {
        ws.send(
          JSON.stringify({ type: "command", id: "shutdown", command: { name: "runner.shutdown" } }),
        );
      } else if (msg.type === "reject") {
        done(false);
      } else if (msg.type === "result" && msg.id === "shutdown") {
        done(msg.ok);
      }
    });
    ws.on("error", () => done(false));
  });
}

/** A runner closes within this, also when its agents have to be ended by force. */
const CLOSES_WITHIN_MS = 30_000;

export interface StopRunnerOptions {
  timeoutMs?: number;
  lock?: RunnerLock | undefined;
}

/**
 * Stop the runner for a home (`codeden stop`): graceful shutdown request first, which closes its
 * sessions as a stop does, then `endRunner` if it is still alive. `lock`: the runner's, for one that
 * is closing already and has taken its lock file away. Returns the stopped pid, or undefined when no
 * runner was running or it runs on.
 */
export async function stopRunner(
  lockFile: string,
  { timeoutMs = CLOSES_WITHIN_MS, lock = readLock(lockFile) }: StopRunnerOptions = {},
): Promise<number | undefined> {
  if (!lock || !isAlive(lock.pid)) return undefined;
  const isAnswering = await requestShutdown(lock);
  // One that is closing takes no more requests.
  const isClosing = isAnswering || readLock(lockFile)?.pid !== lock.pid;
  if (isClosing && (await waitForExit(lock.pid, timeoutMs))) return lock.pid;
  const home = dirname(dirname(lockFile));
  const rows = await endThenList([]).catch(() => []);
  const row = rows.find((r) => r.pid === lock.pid);
  if (row && isLockOwner(row, lock, home)) await endRunner(row, readAgentRecords(home));
  if (!(await waitForExit(lock.pid, 5_000))) return undefined;
  // A killed runner cannot remove its own lock file.
  if (readLock(lockFile)?.pid === lock.pid) rmSync(lockFile, { force: true });
  return lock.pid;
}
