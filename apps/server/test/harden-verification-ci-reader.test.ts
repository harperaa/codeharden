import { EventEmitter } from "node:events";
import { describe, expect, it } from "vitest";
import type { FilterInput, WorkflowFile } from "../src/harden/verification/ci-filters";
import { WORKFLOW_LIMITS } from "../src/harden/verification/ci-patterns";
import {
  READ_MS,
  type ReaderDeps,
  type ReaderThread,
  realDeps,
  ThreadReader,
  TOO_LONG,
} from "../src/harden/verification/ci-reader";
import { answerTo, type WorkflowQuestion } from "../src/harden/verification/ci-worker";

/**
 * Workflow files are read in a thread of their own, within a time limit
 * (`src/harden/verification/ci-reader.ts`). The thread is scripted and so is its clock, except in
 * the one test that starts the real one, which has no limit there.
 */

const CI: WorkflowFile = {
  path: ".github/workflows/ci.yml",
  text: "on: pull_request\njobs:\n  result:\n    name: CI result\n",
};
const change = { paths: ["a.ts"], complete: true, baseBranch: "harden", headBranch: "x" };
const input: FilterInput = { ...change, names: ["CI result"], refs: [[CI]] };
const list = <T>(n: number, one: (i: number) => T): T[] =>
  Array.from({ length: n }, (_, i) => one(i));

/** Answers at once, or never while `stuck` or once ended. */
class ScriptedThread extends EventEmitter {
  ended = false;
  asked = 0;
  constructor(private readonly world: { stuck: boolean }) {
    super();
    setImmediate(() => this.emit("message", "ready"));
  }
  postMessage(q: WorkflowQuestion): void {
    this.asked += 1;
    if (this.world.stuck) return;
    setImmediate(() => this.emit("message", answerTo(q)));
  }
  async terminate(): Promise<number> {
    this.ended = true;
    this.emit("exit", 1);
    return 1;
  }
  unref(): void {}
}

function scripted() {
  const world = { stuck: false };
  const threads: ScriptedThread[] = [];
  const timers = new Map<() => void, number>();
  const deps: ReaderDeps = {
    start: () => {
      const thread = new ScriptedThread(world);
      threads.push(thread);
      return thread as unknown as ReaderThread;
    },
    after: (ms, then) => {
      timers.set(then, ms);
      return () => timers.delete(then);
    },
  };
  const flush = async () => {
    for (let i = 0; i < 5; i += 1) await new Promise((done) => setImmediate(done));
  };
  /** The time a question may take is over. */
  const limit = async () => {
    await flush();
    for (const [then, ms] of [...timers]) if (ms === READ_MS) then();
  };
  return { world, threads, timers, flush, limit, reader: new ThreadReader(deps) };
}

describe("the workflow file reader", () => {
  it("answers one question after the other in one thread", async () => {
    const { reader, threads, timers } = scripted();
    const [jobs, none] = await Promise.all([
      reader.expected([CI], "pull_request", change),
      reader.notApplicable(input),
    ]);
    expect(jobs).toMatchObject({ jobs: [{ name: "CI result", runs: "yes" }], unreadable: [] });
    expect(none).toEqual([]);
    expect(threads).toHaveLength(1);
    expect(timers.size).toBe(0);
  });

  it("ends a thread that takes too long twice, and doesn't read those files again", async () => {
    const { world, reader, threads, limit } = scripted();
    world.stuck = true;
    const slow = reader.expected([CI], "pull_request", change);
    await limit();
    await limit();
    expect(await slow).toBe(TOO_LONG);
    expect(threads.map((t) => t.ended)).toEqual([true, true]);
    world.stuck = false;
    expect(await reader.expected([CI], "pull_request", change)).toBe(TOO_LONG);
    expect(threads).toHaveLength(2);
    // Another version of the files is read, in a new thread.
    const next = { ...CI, text: `${CI.text}# newer\n` };
    expect(await reader.expected([next], "pull_request", change)).toMatchObject({ unreadable: [] });
    expect(threads).toHaveLength(3);
  });

  it("asks once more when the time passed, and keeps nothing against files that answer", async () => {
    const { world, reader, threads, timers, flush, limit } = scripted();
    world.stuck = true;
    const slow = reader.expected([CI], "pull_request", change);
    await flush();
    world.stuck = false;
    await limit();
    const read = { jobs: [{ name: "CI result", runs: "yes" }], unreadable: [] };
    expect(await slow).toMatchObject(read);
    expect(threads.map((t) => t.ended)).toEqual([true, false]);
    expect(await reader.expected([CI], "pull_request", change)).toMatchObject(read);
    expect(threads).toHaveLength(2);
    expect(timers.size).toBe(0);
  });

  it("requires every check when the filters take too long, whichever is asked about", async () => {
    const { world, reader, threads, limit } = scripted();
    const filtered = {
      ...CI,
      text: CI.text?.replace("pull_request", "push: { tags: [v1] }") ?? "",
    };
    const asked = { ...input, refs: [[filtered]] };
    world.stuck = true;
    const slow = reader.notApplicable(asked);
    await limit();
    await limit();
    expect(await slow).toEqual([]);
    world.stuck = false;
    expect(await reader.notApplicable({ ...asked, names: ["other", "CI result"] })).toEqual([]);
    expect(threads).toHaveLength(2);
  });

  it("goes on in a new thread when one breaks", async () => {
    const { world, reader, threads } = scripted();
    await reader.notApplicable(input);
    // Between two questions: nothing is known to be wrong with any file.
    threads[0]?.emit("error", new Error("gone"));
    expect(await reader.expected([CI], "pull_request", change)).toMatchObject({ unreadable: [] });
    world.stuck = true;
    const broken = reader.notApplicable({ ...input, paths: ["b.ts"] });
    await new Promise((done) => setTimeout(done));
    threads[1]?.emit("error", new Error("out of memory"));
    expect(await broken).toEqual([]);
    expect(threads[1]?.ended).toBe(true);
  });

  it("reads files at the limits to an answer in the real thread, and is ended while it works", async () => {
    let stop = false;
    const reader = new ThreadReader({
      ...realDeps,
      after: (ms, then) => {
        if (stop && ms === READ_MS) setImmediate(then);
        return () => undefined;
      },
    });
    const full = (salt: string) =>
      list(2, (i) => ({
        path: `${i}.yml`,
        text: `# ${salt}${i}\n${",".repeat(WORKFLOW_LIMITS.fileChars - 100)}`,
      }));
    expect(await reader.expected(full("a"), "pull_request", change)).toEqual({
      jobs: [],
      unreadable: ["0.yml", "1.yml"],
    });
    const patterns = list(200, (i) => `'p${i}'`).join(", ");
    const files = list(10, (i) => ({
      path: `${i}.yml`,
      text: `# ${i}\non:\n  pull_request:\n    paths: [${patterns}]\njobs:\n  j${i}: {}\n`,
    }));
    const paths = list(2_900, (i) => `${i}/${"x".repeat(200)}`);
    const many = await reader.expected(files, "pull_request", { ...change, paths });
    expect(many).toMatchObject({ jobs: [], unreadable: files.map((f) => f.path) });
    stop = true;
    expect(await reader.expected(full("b"), "pull_request", change)).toBe(TOO_LONG);
    stop = false;
    expect(await reader.expected([CI], "pull_request", change)).toMatchObject({ unreadable: [] });
  });
});
