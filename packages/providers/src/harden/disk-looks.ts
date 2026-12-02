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
 * at that path or below it is made for a while (`BACKOFF_MS`, doubling), and after `MAX_STALLS` of
 * them none there until `QUIET_MS` pass without one (then one look is tried, and another stall
 * pauses again at once); looks elsewhere go on, until `MAX_ALL_STALLS` stalls anywhere pause them
 * all (`LookPacing`). Every look not made is `unknown`, which asks and says where.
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
  /** No answer (`why`), and where looks stopped answering when it is one folder (or path). */
  | { kind: "unknown"; why: NoAnswer; folder?: string };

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
 * Looks without an answer, in all the process's folders, after which no look is made anywhere
 * until `QUIET_MS` pass without one: each holds a thread stuck in the system.
 */
export const MAX_ALL_STALLS = 2 * MAX_STALLS;

/** The record of looks without an answer in one folder (`LookPacing`), or in all of them. */
class Stalls {
  count = 0;
  last = Number.NEGATIVE_INFINITY;
  resumeAt = Number.NEGATIVE_INFINITY;

  /** After `QUIET_MS` without a stall: cleared, or after a pause one more look is tried first. */
  settle(t: number, max: number): void {
    if (this.count === 0 || t - this.last < QUIET_MS) return;
    // Another stall right after a pause pauses again at once, so a mount that stays stuck holds
    // at most one more thread per quiet time.
    this.count = this.count >= max ? max - 1 : 0;
    this.last = t;
    this.resumeAt = Number.NEGATIVE_INFINITY;
  }

  stall(t: number): void {
    this.count += 1;
    this.last = t;
    this.resumeAt = t + Math.min(BACKOFF_MS * 2 ** (this.count - 1), MAX_BACKOFF_MS);
  }
}

/** True when `at` is `folder` or under it (`""` holds every path). */
const isUnder = (at: string, folder: string) =>
  folder === "" || at === folder || at.startsWith(`${folder}/`) || at.startsWith(`${folder}\\`);

/** The folder holding `at` (`""` above a top folder). */
function parentOf(at: string): string {
  const cut = Math.max(at.lastIndexOf("/"), at.lastIndexOf("\\"));
  return cut <= 0 ? "" : at.slice(0, cut);
}

/**
 * The process's record of looks without an answer: whether a look at a path may be made now and
 * how long to wait for it. A look without an answer stalls the path looked at: looks there and
 * below it back off (`BACKOFF_MS`, doubling), and after `MAX_STALLS` of them pause until `QUIET_MS`
 * pass without one, while looks elsewhere go on. Two stalled paths in one folder stall that
 * folder. After `MAX_ALL_STALLS` stalls anywhere (each leaves a thread stuck in the system), no
 * look is made anywhere until a quiet time passes. Worker threads ending or failing don't change
 * it; only time without a stall does. `now`: the clock, in ms (a test's own).
 */
export class LookPacing {
  private readonly all = new Stalls();
  private readonly folders = new Map<string, Stalls>();
  private started = false;
  private judgement: number | undefined;
  private waited = 0;

  constructor(private readonly now: () => number = () => performance.now()) {}

  /**
   * How long a look at `at` in `judgement` may wait for its answer, or why none may be made now
   * (with the stalled folder `at` is in, when it is one folder's).
   */
  allow(
    judgement: number | undefined,
    at = "",
  ): { wait: number } | { why: NoAnswer; folder?: string } {
    const t = this.now();
    this.all.settle(t, MAX_ALL_STALLS);
    if (this.all.count >= MAX_ALL_STALLS) return { why: "paused" };
    for (const [folder, stalls] of this.folders) {
      stalls.settle(t, MAX_STALLS);
      if (stalls.count === 0) {
        this.folders.delete(folder);
        continue;
      }
      if (!isUnder(at, folder)) continue;
      if (stalls.count >= MAX_STALLS) return { why: "paused", folder };
      if (t < stalls.resumeAt) return { why: "slow", folder };
    }
    if (judgement === undefined || judgement !== this.judgement) {
      this.judgement = judgement;
      this.waited = 0;
    }
    const left = JUDGEMENT_WAIT_MS - this.waited;
    if (left <= 0) return { why: "slow" };
    return { wait: Math.min(this.started ? WAIT_MS : FIRST_WAIT_MS, left) };
  }

  /** Records a look at `at` that waited `waited` ms, and whether it got its answer. */
  done(waited: number, answered: boolean, at = ""): void {
    this.started = true;
    this.waited += waited;
    if (answered) return;
    const t = this.now();
    this.all.stall(t);
    // What stalls: the path looked at (a stuck mount's own folder stalls the look at it), or the
    // stalled folder that holds it, or with a stalled path beside it, the folder of both.
    let folder = at;
    for (const known of this.folders.keys()) {
      if (isUnder(at, known)) folder = known;
      else if (parentOf(known) === parentOf(at)) folder = parentOf(at);
      else continue;
      break;
    }
    const stalls = this.folders.get(folder) ?? new Stalls();
    for (const [known, before] of this.folders) {
      // A folder widened to hold others takes over their record.
      if (known !== folder && isUnder(known, folder)) {
        stalls.count = Math.max(stalls.count, before.count);
        this.folders.delete(known);
      }
    }
    stalls.stall(t);
    this.folders.set(folder, stalls);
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
  const allowed = pacing.allow(currentJudgement(), path);
  if ("why" in allowed) return { kind: "unknown", why: allowed.why, folder: allowed.folder };
  helper ??= start();
  const now = helper;
  if (!now) return FAILED;
  try {
    const seen = Atomics.load(now.signal, 0);
    now.worker.postMessage(path);
    const from = performance.now();
    const waited = Atomics.wait(now.signal, 0, seen, allowed.wait);
    const reply = waited === "timed-out" ? undefined : receiveMessageOnPort(now.port);
    pacing.done(performance.now() - from, reply !== undefined, path);
    if (reply) return reply.message as Look;
    giveUp(now.worker);
    return { kind: "unknown", why: "slow", folder: path };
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
