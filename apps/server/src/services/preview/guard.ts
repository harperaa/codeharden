import { type ChildProcess, spawn } from "node:child_process";
import type { Readable } from "node:stream";
import { setTimeout as delay } from "node:timers/promises";
import {
  type AppRecord,
  clockNow,
  endLeftovers,
  forgetRecord,
  learn,
  type Means,
  maybeLeft,
  type Seen,
  take,
  watchClock,
  writeRecord,
} from "./leftovers";
import { type Program, type Row, worthTelling } from "./ownership";
import { type Look, signal, watch } from "./system-processes";

/**
 * The guard of one command of an app preview: a small process of its own, between the server and
 * the app (`process.ts` starts it). An app belongs to its server's lifetime, but a server that is
 * killed can't end anything, and Windows ends only what it had started directly. The guard is
 * detached, so it outlives the server just long enough to end the app: the channel between them
 * closes the moment the server is gone, however that happened. Until then it waits and uses no
 * processor time.
 *
 * It is the parent of whatever the command starts and looks a few times who that is while the
 * tree is whole, since launchers end and leave their children behind. What it knows is in a file
 * (`AppRecord`), for the server should the guard be killed, and for the next start should both.
 * With a command that ended and left nothing running, there is nothing to guard and it leaves.
 *
 * An entry of its own in the CLI's and the desktop app's bundles, so it imports only `node:`
 * modules, its neighbours and the rule for what ends (`@codeden/providers/processes`).
 */

export type ToGuard =
  | {
      do: "start";
      command: string;
      cwd: string;
      /** The app's checkout, with `cwd` in it. */
      folder: string;
      env: Record<string, string>;
      file: string;
      projectId: string;
    }
  | { do: "address"; address: string }
  | { do: "stop"; withinMs: number };

export type FromGuard =
  | { output: string }
  /** The command ended, and nothing of it holds its output any more. */
  | { closed: number | null }
  | { failed: string }
  /**
   * Whether everything that ends with the app is gone; if not, which programs that may be. The
   * guard looks around after it, and ends.
   */
  | { stopped: boolean; maybe: Program[] }
  /** Programs of the app that were left running, since someone may be using them. */
  | { stays: Program[] };

const windows = process.platform === "win32";

/**
 * An app settles within these. What starts something may be gone after a moment, so for the first
 * seconds the guard looks again and again who belongs to the app, and a few times after that.
 */
const WATCH_MS = 4_000;
const LOOKS_MS = [6_000, 15_000, 30_000];
/** When to write down what it knows without a look. */
const NOTES_MS = [100, 300, 600, 1_000];
const LOOK_MS = 10_000;
/** To see an end through after the answer, which comes as soon as the app is surely gone. */
const SWEEP_MS = 30_000;
/** Without a server nobody waits, so there is time for a busy computer. */
const ALONE_MS = 120_000;

/** Resolves once it is sent, or can't be: the server is gone. */
function tell(message: FromGuard): Promise<void> {
  return new Promise((resolve) => {
    if (!process.connected || !process.send) return resolve();
    process.send(message, undefined, undefined, () => resolve());
  });
}

class GuardedApp {
  private readonly record: AppRecord;
  private readonly timers: NodeJS.Timeout[];
  private readonly closed: Promise<true>;
  /** The program that was started has ended; what it started may live on. */
  private isOver = false;
  /** macOS and Linux: whether its group had others in it when it ended, and so kept its id. */
  private isGroupKept = false;
  private looking: Promise<void> | null = null;
  /** What ran at the last look and ends with the app. */
  private seen: Row[] = [];
  /** Ending all of it, once that began. */
  private sweep: Promise<Seen | null> | null = null;
  private readonly means: Means;
  private isEnding = false;

  constructor(
    private readonly child: ChildProcess & { pid: number },
    private readonly file: string,
    about: Pick<AppRecord, "projectId" | "folder" | "since">,
    onClosed: () => void,
  ) {
    const now = Date.now();
    const launcher = { pid: child.pid, from: about.since, to: now, until: now };
    this.record = {
      ...about,
      members: [launcher],
      endedAt: null,
      address: null,
      isClockBack: false,
      isLeft: false,
      lookedAt: now,
      clock: clockNow(),
    };
    // It leads a group of its own, which keeps that id from others for as long as it has members.
    const group = () => (!windows && (!this.isOver || this.isGroupKept) ? child.pid : undefined);
    this.means = { group };
    // Before anything else: from here on, whoever comes next can end it.
    this.note();
    child.once("exit", () => {
      this.stillHeld();
      this.isOver = true;
      this.isGroupKept = !windows && signal(-child.pid, 0);
      this.look();
    });
    this.closed = new Promise((resolve) =>
      child.once("close", (code) => {
        resolve(true);
        void tell({ closed: code }).then(onClosed);
      }),
    );
    this.timers = [
      ...LOOKS_MS.map((ms) => setTimeout(() => this.look(), ms)),
      ...NOTES_MS.map((ms) => setTimeout(() => this.note(), ms)),
    ];
    void watch(WATCH_MS, (look) => this.take(look)).catch(() => {});
  }

  private take(look: Look): void {
    if (this.isEnding) return;
    this.stillHeld();
    this.seen = take(this.record, look, this.means).ends;
    this.note();
  }

  /** The end of the program hasn't been told here yet, so it surely has its id until now. */
  private stillHeld(): void {
    const launcher = this.record.members.find((m) => m.pid === this.child.pid);
    if (launcher && !this.isOver) launcher.until = Date.now();
  }

  answersAt(address: string): void {
    this.record.address = address;
    this.look();
  }

  /** What is known, for whoever comes next. Without a file the guard still does its own part. */
  private note(): void {
    watchClock(this.record);
    this.record.lookedAt = Date.now();
    this.stillHeld();
    try {
      writeRecord(this.file, this.record);
    } catch {}
  }

  private look(): void {
    if (this.isEnding) return;
    // Now, as a look takes its time: what the command started until this moment is the app's.
    this.note();
    if (this.looking) return;
    this.looking = learn(this.record, LOOK_MS, this.means)
      .then((seen) => {
        if (seen) this.seen = seen.ends;
        if (!this.isEnding) this.note();
      })
      .catch(() => {})
      .finally(() => {
        this.looking = null;
      });
  }

  /** Its command has ended with everything that held its output. */
  isGone(): Promise<boolean> {
    return this.isClosed(0);
  }

  private isClosed(ms: number): Promise<boolean> {
    return Promise.race([this.closed, delay(ms, false, { ref: false })]);
  }

  /**
   * Ends the app and says whether it is gone: everything that ends with it, and its output closed,
   * so nothing else of it is left either. Who answers at its address then is someone else. A program
   * of it that stays, such as an editor it opened, may hold the output for as long as it likes.
   */
  async end(withinMs: number): Promise<{ stopped: boolean; maybe: Program[] }> {
    this.isEnding = true;
    for (const timer of this.timers) clearTimeout(timer);
    this.sweep ??= this.endAll(withinMs);
    const late = delay(withinMs, null, { ref: false });
    const seen = await Promise.race([this.sweep, late, this.closed.then(() => null)]);
    if (await this.isClosed(seen ? 1_000 : 0)) return { stopped: true, maybe: [] };
    if (seen && seen.stays.length > 0) return { stopped: true, maybe: [] };
    return { stopped: false, maybe: seen ? maybeLeft(this.record, seen.rows, true) : [] };
  }

  private endAll(withinMs: number): Promise<Seen | null> {
    const sweepMs = Math.max(withinMs, SWEEP_MS);
    // Its handle is ours, so this is the very program, and its end is heard.
    if (windows && !this.isOver) this.child.kill();
    // What it knows goes at once, and what has changed since with the look after that. Elsewhere a
    // look takes a moment only, and a program can turn into another one without a new id.
    const first = windows ? this.seen.filter((row) => row.pid !== this.child.pid) : [];
    return endLeftovers(this.record, sweepMs, { ...this.means, first });
  }

  /** Whether the command has ended and nothing it started runs on. */
  async isAlone(): Promise<boolean> {
    await this.looking;
    this.stillHeld();
    const seen = await learn(this.record, LOOK_MS, this.means);
    return this.isOver && seen?.ends.length === 0;
  }

  /** The last thing: ends what had left the tree without a sign, and forgets the app. */
  async finish(isGone: boolean): Promise<void> {
    this.isEnding = true;
    const seen = await (this.sweep ?? this.endAll(SWEEP_MS));
    await tell({ stays: worthTelling(seen?.stays ?? [], this.record.folder) });
    this.record.endedAt = Date.now();
    this.record.isLeft = !isGone;
    if (isGone && seen) forgetRecord(this.file);
    // The next start of the server looks once more, and says so if something may be left.
    else writeRecord(this.file, this.record);
  }
}

function start(order: Extract<ToGuard, { do: "start" }>): GuardedApp | null {
  const since = Date.now();
  const child = spawn(order.command, [], {
    cwd: order.cwd,
    env: order.env,
    shell: true,
    windowsHide: true,
    detached: !windows,
    stdio: ["ignore", "pipe", "pipe"],
  });
  child.once("error", (error) => void tell({ failed: error.message }));
  const pass = (stream: Readable | null) =>
    stream?.setEncoding("utf8").on("data", (text: string) => {
      // One at a time, so an app that prints faster than it is read waits.
      stream.pause();
      void tell({ output: text }).then(() => stream.resume());
    });
  pass(child.stdout);
  pass(child.stderr);
  if (child.pid === undefined) return null;
  const { projectId, folder } = order;
  const about = { projectId, folder, since };
  const leaveIfAlone = () => {
    work = work.then(async () => {
      if (await app?.isAlone()) await end(0);
    });
  };
  return new GuardedApp(child as ChildProcess & { pid: number }, order.file, about, leaveIfAlone);
}

let app: GuardedApp | null = null;
/** One thing at a time: a server that goes in the middle of a stop finds it being done. */
let work: Promise<unknown> = Promise.resolve();

async function end(withinMs: number): Promise<void> {
  const told =
    app && !(await app.isGone()) ? await app.end(withinMs) : { stopped: true, maybe: [] };
  await tell(told);
  await app?.finish(told.stopped);
  process.exit(0);
}
const endAlone = () => {
  work = work.then(() => end(ALONE_MS)).catch(() => process.exit(1));
};

process.on("message", (order: ToGuard) => {
  if (order.do === "start") app ??= start(order);
  else if (order.do === "address") app?.answersAt(order.address);
  else work = work.then(() => end(order.withinMs)).catch(() => process.exit(1));
});
process.on("disconnect", endAlone);
// Told to end by someone else, it doesn't leave the app behind either.
for (const name of ["SIGTERM", "SIGINT", "SIGHUP"] as const) process.on(name, endAlone);
