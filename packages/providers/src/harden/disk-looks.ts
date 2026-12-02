import { lstatSync, readlinkSync } from "node:fs";
import {
  MessageChannel,
  type MessagePort,
  receiveMessageOnPort,
  Worker,
} from "node:worker_threads";

/**
 * One look at one path on disk, for the reading by real paths (`./file-system-names`, §11.2).
 * This module is CodeHarden's.
 *
 * The classifier judges synchronously in the runner's process, so a look that never returns (a
 * network mount that stopped answering) would hold up every session. A look is therefore made in
 * a worker thread that the judging thread waits for with a deadline (`Atomics.wait`): a look
 * without an answer in time is `unknown`, which asks, and the worker is given up (a thread stuck
 * in the system stays stuck; the judging thread doesn't). While `MAX_STUCK` workers given up
 * haven't ended, every look is `unknown`; one that ends after all was only slow and stops counting.
 */

/** What a look found: a link and where it points, something else, or nothing to follow. */
export type Look =
  | { kind: "link"; target: string }
  | { kind: "entry" }
  /** Nothing there, or a name the system refuses (`ENOENT`, `ENOTDIR`, `EINVAL`): it ends here. */
  | { kind: "missing" }
  /** Not allowed to look (`EACCES`, `EPERM`): the agent, running as the same user, isn't either. */
  | { kind: "closed" }
  /** Any other error, or no answer in time. */
  | { kind: "unknown" };

/** Looks at a path. */
export type Looker = (path: string) => Look;

const ENDS = new Set(["ENOENT", "ENOTDIR", "EINVAL"]);
const CLOSED = new Set(["EACCES", "EPERM"]);

/** A look made on this thread. For tests, and the worker's own reference. */
export function lookHere(path: string): Look {
  try {
    return lstatSync(path).isSymbolicLink()
      ? { kind: "link", target: readlinkSync(path) }
      : { kind: "entry" };
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code ?? "";
    if (ENDS.has(code)) return { kind: "missing" };
    return CLOSED.has(code) ? { kind: "closed" } : { kind: "unknown" };
  }
}

/** The worker's code: `lookHere`, answering on the port it is given, then raising the flag. */
const WORKER_SOURCE = `
const { parentPort, workerData } = require("node:worker_threads");
const { lstatSync, readlinkSync } = require("node:fs");
const { port, flag } = workerData;
const signal = new Int32Array(flag);
const ENDS = new Set(["ENOENT", "ENOTDIR", "EINVAL"]);
const CLOSED = new Set(["EACCES", "EPERM"]);
function look(path) {
  try {
    return lstatSync(path).isSymbolicLink()
      ? { kind: "link", target: readlinkSync(path) }
      : { kind: "entry" };
  } catch (error) {
    const code = (error && error.code) || "";
    if (ENDS.has(code)) return { kind: "missing" };
    return CLOSED.has(code) ? { kind: "closed" } : { kind: "unknown" };
  }
}
parentPort.on("message", (path) => {
  port.postMessage(look(path));
  Atomics.add(signal, 0, 1);
  Atomics.notify(signal, 0);
});
`;

/** How long the judging thread waits for a worker's first answer (it starts first), in ms. */
const FIRST_WAIT_MS = 5_000;
/** How long it waits for any later answer, in ms (a look takes microseconds; this is for a busy machine). */
const WAIT_MS = 2_000;
/**
 * Workers given up and not yet ended before every look is `unknown`. Each one may be a thread
 * stuck in the system for good (it never ends), so they are not replaced without end.
 */
const MAX_STUCK = 8;

const UNKNOWN: Look = { kind: "unknown" };

interface Helper {
  worker: Worker;
  port: MessagePort;
  signal: Int32Array;
  answered: boolean;
}

let helper: Helper | undefined;
let stuck = 0;
/** Workers given up without an answer that haven't ended yet: each counts in `stuck`. */
const abandoned = new Set<Worker>();

function start(): Helper | undefined {
  try {
    const { port1, port2 } = new MessageChannel();
    const signal = new Int32Array(new SharedArrayBuffer(4));
    const worker = new Worker(WORKER_SOURCE, {
      eval: true,
      workerData: { port: port2, flag: signal.buffer },
      transferList: [port2],
    });
    worker.unref();
    // A worker that fails or ends is replaced on the next look.
    worker.on("error", () => giveUp(worker));
    worker.on("exit", () => {
      // A worker given up that ends after all was only slow, not stuck in the system.
      if (abandoned.delete(worker)) stuck -= 1;
      giveUp(worker);
    });
    return { worker, port: port1, signal, answered: false };
  } catch {
    return undefined;
  }
}

function giveUp(worker: Worker): void {
  if (helper?.worker !== worker) return;
  helper = undefined;
  void worker.terminate().catch(() => {});
}

/** A look made by the worker, waiting at most the deadline for its answer. */
export function lookInWorker(path: string): Look {
  if (stuck >= MAX_STUCK) return UNKNOWN;
  helper ??= start();
  const now = helper;
  if (!now) return UNKNOWN;
  const seen = Atomics.load(now.signal, 0);
  now.worker.postMessage(path);
  const waited = Atomics.wait(now.signal, 0, seen, now.answered ? WAIT_MS : FIRST_WAIT_MS);
  const reply = waited === "timed-out" ? undefined : receiveMessageOnPort(now.port);
  if (!reply) {
    stuck += 1;
    abandoned.add(now.worker);
    giveUp(now.worker);
    return UNKNOWN;
  }
  now.answered = true;
  return reply.message as Look;
}

let looker: Looker = lookInWorker;

/** The current way to look (`lookInWorker` unless a test set another). */
export function look(path: string): Look {
  return looker(path);
}

/** For tests: look with `use` instead, until the returned function puts the default back. */
export function lookWith(use: Looker): () => void {
  const before = looker;
  looker = use;
  return () => {
    looker = before;
  };
}
