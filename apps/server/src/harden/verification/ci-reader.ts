import { createHash } from "node:crypto";
import type { EventEmitter } from "node:events";
import { existsSync } from "node:fs";
import { resolve } from "node:path";
import { Worker } from "node:worker_threads";
import type { ExpectedJobs, FilterInput, WorkflowFile } from "./ci-filters";
import type { WorkflowAnswer, WorkflowQuestion } from "./ci-worker";

/**
 * Reading workflow files with a bound on the work as a whole: parsing them and matching their
 * filters happens in a thread of its own (`ci-worker.ts`), one question at a time, and a question
 * that takes longer than `READ_MS` ends the thread. It is asked once more in a new one, because
 * the time also passes while this process is busy and an answer waits to be taken. After that its
 * answer is `TOO_LONG`, which is never a pass and never "nothing is required", and it is kept: the
 * same files with the same change aren't read again.
 */

/** The files couldn't be read within the limit, and won't be tried again. */
export const TOO_LONG = "too_long";

/** How long one try of a question may take. This repository's own files take a small part of it. */
export const READ_MS = 2_000;
/** How long the thread may take to start: on a busy computer that says nothing about the files. */
const START_MS = 60_000;
/** Questions remembered as too long. */
const KEPT = 500;

/** What both callers ask (`track/expected.ts`, `ci-applicable.ts`). */
export interface WorkflowReader {
  /** `expectedJobs`. */
  expected(
    files: readonly WorkflowFile[],
    event: "pull_request" | "push",
    change: Omit<FilterInput, "names" | "refs">,
  ): Promise<ExpectedJobs | typeof TOO_LONG>;
  /** `notApplicableChecks`; none when it takes too long, so every check stays required. */
  notApplicable(input: FilterInput): Promise<string[]>;
}

/** The part of a `Worker` used here. */
export type ReaderThread = EventEmitter &
  Pick<Worker, "terminate" | "unref"> & { postMessage(q: WorkflowQuestion): void };

export interface ReaderDeps {
  start(): ReaderThread;
  /** Call back after a time; returns how to call it off. */
  after(ms: number, then: () => void): () => void;
}

/** The thread's script beside the bundle, or its source while developing. */
function startThread(): ReaderThread {
  const here = import.meta.dirname;
  const bundled = resolve(here, "workflow-reader.js");
  const resourceLimits = { maxOldGenerationSizeMb: 256 };
  if (existsSync(bundled)) return new Worker(bundled, { resourceLimits, execArgv: [] });
  return new Worker(resolve(here, "ci-worker.ts"), {
    resourceLimits,
    execArgv: ["--import", import.meta.resolve("tsx")],
  });
}

export const realDeps: ReaderDeps = {
  start: startThread,
  after: (ms, then) => {
    const timer = setTimeout(then, ms);
    return () => clearTimeout(timer);
  },
};

/** The question but for the names asked about, which change while a pull request's checks report. */
function keyOf(q: WorkflowQuestion): string {
  const what = q.about === "expected" ? q : { ...q.input, names: [], about: q.about };
  return createHash("sha256").update(JSON.stringify(what)).digest("hex");
}

export class ThreadReader implements WorkflowReader {
  /** Started with the first question; null again once it ended. */
  private thread: Promise<ReaderThread> | null = null;
  private last: Promise<unknown> = Promise.resolve();
  private readonly tooLong = new Set<string>();

  constructor(private readonly deps: ReaderDeps = realDeps) {}

  async expected(
    files: readonly WorkflowFile[],
    event: "pull_request" | "push",
    change: Omit<FilterInput, "names" | "refs">,
  ): Promise<ExpectedJobs | typeof TOO_LONG> {
    return (await this.ask({ about: "expected", files, event, change })) as
      | ExpectedJobs
      | typeof TOO_LONG;
  }

  async notApplicable(input: FilterInput): Promise<string[]> {
    const answer = await this.ask({ about: "not_applicable", input });
    return answer === TOO_LONG ? [] : (answer as string[]);
  }

  /** One at a time: the limit is each question's own. */
  private ask(q: WorkflowQuestion): Promise<WorkflowAnswer | typeof TOO_LONG> {
    const mine = this.last.then(() => this.answer(q));
    this.last = mine.catch(() => undefined);
    return mine;
  }

  private async answer(q: WorkflowQuestion): Promise<WorkflowAnswer | typeof TOO_LONG> {
    const key = keyOf(q);
    if (this.tooLong.has(key)) return TOO_LONG;
    let answer = await this.once(q);
    if (answer === "over") answer = await this.once(q);
    if (answer !== "over" && answer !== "broke") return answer;
    this.keep(key);
    return TOO_LONG;
  }

  /** One try: `over` when the time passed, `broke` when the thread ended on it. */
  private async once(q: WorkflowQuestion): Promise<WorkflowAnswer | "over" | "broke"> {
    this.thread ??= this.start();
    const thread = await this.thread.catch((error: unknown) => {
      // It didn't start, which says nothing about the files: the next question tries again.
      this.thread = null;
      throw error;
    });
    return new Promise((done) => {
      const end = (answer: WorkflowAnswer | "over" | "broke") => {
        callOff();
        thread.off("message", end);
        thread.off("error", broke);
        thread.off("exit", broke);
        done(answer);
      };
      // Whatever is asked next gets a new thread.
      const giveUp = (why: "over" | "broke") => {
        this.thread = null;
        end(why);
        void thread.terminate();
      };
      // Out of memory, say.
      const broke = () => giveUp("broke");
      const callOff = this.deps.after(READ_MS, () => giveUp("over"));
      thread.on("message", end);
      thread.on("error", broke);
      thread.on("exit", broke);
      thread.postMessage(q);
    });
  }

  private keep(key: string): void {
    this.tooLong.add(key);
    const [oldest] = this.tooLong;
    if (this.tooLong.size > KEPT && oldest !== undefined) this.tooLong.delete(oldest);
  }

  /** Resolves once the thread has loaded its code, so starting it isn't counted as reading. */
  private start(): Promise<ReaderThread> {
    const started = new Promise<ReaderThread>((ready, fail) => {
      const thread = this.deps.start();
      // It never keeps the app running.
      thread.unref();
      const ended = (error?: unknown) => {
        callOff();
        if (this.thread === started) this.thread = null;
        fail(error instanceof Error ? error : new Error("the workflow file reader ended"));
      };
      const callOff = this.deps.after(START_MS, () => {
        void thread.terminate();
        ended(new Error("the workflow file reader didn't start"));
      });
      thread.once("message", () => {
        callOff();
        ready(thread);
      });
      // Kept for as long as the thread lives: one that ends between two questions is replaced.
      thread.on("error", ended);
      thread.on("exit", ended);
    });
    return started;
  }
}

let shared: ThreadReader | null = null;

/** The app's one reader: every project and both callers share its thread. */
export function workflowReader(): WorkflowReader {
  shared ??= new ThreadReader();
  return shared;
}
