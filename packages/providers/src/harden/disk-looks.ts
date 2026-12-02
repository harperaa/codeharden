import { lstatSync, readlinkSync } from "node:fs";
import {
  MessageChannel,
  type MessagePort,
  receiveMessageOnPort,
  Worker,
} from "node:worker_threads";
import { currentJudgement } from "../policy/harden-scan";

/**
 * One look at one path on disk, for the reading by real paths (`./file-system-names`, §11.2).
 * This module is CodeHarden's.
 *
 * The classifier judges synchronously in the runner's process, so a look that never returns (a
 * network mount that stopped answering) would hold up every session. A look is therefore made in
 * a worker thread that the judging thread waits for with a deadline (`Atomics.wait`): a look
 * without an answer in time is `unknown`, which asks, and the worker is given up (a thread stuck
 * in the system stays stuck; the judging thread doesn't). How long the judging thread may wait is
 * kept by `LookPacing`: the first worker's first answer gets `FIRST_WAIT_MS`, every later look
 * `WAIT_MS`, and one judgement `JUDGEMENT_WAIT_MS` in all; after a look without an answer no look
 * is made for a while (`BACKOFF_MS`, doubling), and after `MAX_STALLS` of them none at all until
 * `QUIET_MS` pass without one (then one look is tried, and another stall pauses again at once).
 * Every look not made is `unknown`, which asks.
 */

/** Why a look has no answer: no answer in time, looks paused after repeated stalls, or an error. */
export type NoAnswer = "slow" | "paused" | "failed";

/** What a look found: a link and where it points, something else, or nothing to follow. */
export type Look =
  | { kind: "link"; target: string }
  | { kind: "entry" }
  /** Nothing there, or a name the system refuses (`ENOENT`, `ENOTDIR`, `EINVAL`): it ends here. */
  | { kind: "missing" }
  /** Not allowed to look (`EACCES`, `EPERM`): the agent, running as the same user, isn't either. */
  | { kind: "closed" }
  /** No answer (`why`). */
  | { kind: "unknown"; why: NoAnswer };

/** Looks at a path. */
export type Looker = (path: string) => Look;

const ENDS = new Set(["ENOENT", "ENOTDIR", "EINVAL"]);
const CLOSED = new Set(["EACCES", "EPERM"]);

const FAILED: Look = { kind: "unknown", why: "failed" };

/** A look made on this thread. For tests, and the worker's own reference. */
export function lookHere(path: string): Look {
  try {
    return lstatSync(path).isSymbolicLink()
      ? { kind: "link", target: readlinkSync(path) }
      : { kind: "entry" };
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code ?? "";
    if (ENDS.has(code)) return { kind: "missing" };
    return CLOSED.has(code) ? { kind: "closed" } : FAILED;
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
    return CLOSED.has(code) ? { kind: "closed" } : { kind: "unknown", why: "failed" };
  }
}
parentPort.on("message", (path) => {
  port.postMessage(look(path));
  Atomics.add(signal, 0, 1);
  Atomics.notify(signal, 0);
});
`;

/** How long the judging thread waits for the process's first answer (the worker starts first), in ms. */
export const FIRST_WAIT_MS = 5_000;
/** How long it waits for any later answer, in ms (a look takes microseconds; this is for a busy machine). */
export const WAIT_MS = 2_000;
/** How long one judgement waits for looks in all, in ms. */
export const JUDGEMENT_WAIT_MS = 5_000;
/** No look is made for this long after one without an answer, in ms; doubled for each one since. */
export const BACKOFF_MS = 1_000;
/** The longest such pause, in ms. */
export const MAX_BACKOFF_MS = 60_000;
/** Looks without an answer after which no look is made until `QUIET_MS` pass without one. */
export const MAX_STALLS = 8;
/** Time without a look going unanswered after which looks are made again, in ms. */
export const QUIET_MS = 5 * 60_000;

/**
 * The process's record of looks without an answer: whether a look may be made now and how long
 * to wait for it. Worker threads ending or failing don't change it; only time without a stall
 * does. `now`: the clock, in ms (a test's own).
 */
export class LookPacing {
  private stalls = 0;
  private lastStall = Number.NEGATIVE_INFINITY;
  private resumeAt = Number.NEGATIVE_INFINITY;
  private started = false;
  private judgement: number | undefined;
  private waited = 0;

  constructor(private readonly now: () => number = () => performance.now()) {}

  /** How long a look in `judgement` may wait for its answer, or why none may be made now. */
  allow(judgement: number | undefined): { wait: number } | { why: NoAnswer } {
    const t = this.now();
    if (this.stalls > 0 && t - this.lastStall >= QUIET_MS) {
      // After a pause one look is tried first: another stall pauses again at once, so a mount
      // that stays stuck holds at most one more thread per quiet time.
      const paused = this.stalls >= MAX_STALLS;
      this.stalls = paused ? MAX_STALLS - 1 : 0;
      this.lastStall = t;
      this.resumeAt = Number.NEGATIVE_INFINITY;
    }
    if (this.stalls >= MAX_STALLS) return { why: "paused" };
    if (t < this.resumeAt) return { why: "slow" };
    if (judgement === undefined || judgement !== this.judgement) {
      this.judgement = judgement;
      this.waited = 0;
    }
    const left = JUDGEMENT_WAIT_MS - this.waited;
    if (left <= 0) return { why: "slow" };
    return { wait: Math.min(this.started ? WAIT_MS : FIRST_WAIT_MS, left) };
  }

  /** Records a look that waited `waited` ms, and whether it got its answer. */
  done(waited: number, answered: boolean): void {
    this.started = true;
    this.waited += waited;
    if (answered) return;
    this.stalls += 1;
    this.lastStall = this.now();
    this.resumeAt = this.lastStall + Math.min(BACKOFF_MS * 2 ** (this.stalls - 1), MAX_BACKOFF_MS);
  }
}

interface Helper {
  worker: Worker;
  port: MessagePort;
  signal: Int32Array;
}

let helper: Helper | undefined;
const pacing = new LookPacing();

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
    // A worker that fails or ends is replaced on the next look; the record of stalls stays.
    worker.on("error", () => giveUp(worker));
    worker.on("exit", () => giveUp(worker));
    return { worker, port: port1, signal };
  } catch {
    return undefined;
  }
}

function giveUp(worker: Worker): void {
  if (helper?.worker !== worker) return;
  helper = undefined;
  void worker.terminate().catch(() => {});
}

/** A look made by the worker, waiting for its answer as long as `LookPacing` allows. */
export function lookInWorker(path: string): Look {
  const allowed = pacing.allow(currentJudgement());
  if ("why" in allowed) return { kind: "unknown", why: allowed.why };
  helper ??= start();
  const now = helper;
  if (!now) return FAILED;
  try {
    const seen = Atomics.load(now.signal, 0);
    now.worker.postMessage(path);
    const from = performance.now();
    const waited = Atomics.wait(now.signal, 0, seen, allowed.wait);
    const reply = waited === "timed-out" ? undefined : receiveMessageOnPort(now.port);
    pacing.done(performance.now() - from, reply !== undefined);
    if (reply) return reply.message as Look;
    giveUp(now.worker);
    return { kind: "unknown", why: "slow" };
  } catch {
    giveUp(now.worker);
    return FAILED;
  }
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
