import { describe, expect, it } from "vitest";
import type { PreviewExit, PreviewProcess, SpawnSpec } from "../src/harden/dev-preview/process";
import {
  failedFilesFromVitestJson,
  type GitResult,
  splitTestCommand,
  TestJob,
  type TestJobDeps,
  testArgv,
} from "../src/harden/verify-tests";

/** Verification's local test jobs (phase 4b): the shared engine of the server and the runner. */

const SHA = "a".repeat(40);

describe("the words a test job runs", () => {
  it("splits a command into words, quotes keeping spaces, and refuses shell syntax", () => {
    expect(splitTestCommand("pnpm exec vitest run")).toEqual(["pnpm", "exec", "vitest", "run"]);
    expect(splitTestCommand(`node "my runner.js" '--a b'`)).toEqual([
      "node",
      "my runner.js",
      "--a b",
    ]);
    for (const bad of ["a && b", "a; b", "a | b", "a > f", "$(a)", "a `b`", "a\\b", ""]) {
      expect(() => splitTestCommand(bad)).toThrow();
    }
    expect(() => splitTestCommand(`a "b`)).toThrow();
  });

  it("puts each file in its own argument, never in a word a shell reads", () => {
    const files = ["src/a b.ts", "src/c.ts"];
    expect(testArgv("pnpm exec vitest related --run {files}", "testRelated", files, null)).toEqual({
      file: "pnpm",
      args: ["exec", "vitest", "related", "--run", "src/a b.ts", "src/c.ts"],
    });
    // A retry of `test` runs the failing files alone; none: the whole suite.
    expect(testArgv("make test", "test", [], null)).toEqual({ file: "make", args: ["test"] });
    expect(testArgv("make test", "test", ["x.test.ts"], null).args).toEqual(["test", "x.test.ts"]);
    expect(() => testArgv("vitest related", "testRelated", ["a.ts"], null)).toThrow();
    expect(() => testArgv("vitest related {files}", "testRelated", [], null)).toThrow();
  });

  it("asks Vitest alone for its JSON report", () => {
    const vitest = testArgv("pnpm exec vitest run", "test", [], "/tmp/r/vitest.json");
    expect(vitest.args.slice(-3)).toEqual([
      "--reporter=default",
      "--reporter=json",
      "--outputFile.json=/tmp/r/vitest.json",
    ]);
    expect(testArgv("make test", "test", [], "/tmp/r/vitest.json").args).toEqual(["test"]);
  });
});

describe("Vitest's JSON report", () => {
  const report = (results: unknown) => JSON.stringify({ testResults: results });

  it("names the failing test files, relative to the checkout", () => {
    const text = report([
      { name: "/w/co/src/a.test.ts", status: "failed" },
      { name: "/w/co/src/b.test.ts", status: "passed" },
      { name: "/w/co/src/a.test.ts", status: "failed" },
      { name: "/elsewhere/x.test.ts", status: "failed" },
    ]);
    expect(failedFilesFromVitestJson(text, "/w/co")).toEqual(["src/a.test.ts"]);
  });

  it("names nothing when it isn't a report, or no file failed in it", () => {
    expect(failedFilesFromVitestJson("not json", "/w/co")).toBeNull();
    expect(failedFilesFromVitestJson("{}", "/w/co")).toBeNull();
    expect(
      failedFilesFromVitestJson(report([{ name: "/w/co/a.test.ts", status: "passed" }]), "/w/co"),
    ).toBeNull();
  });
});

/** Scripted git, processes and files: the job's checkout, run and clean-up, in order. */
function scripted(opts: {
  exit?: PreviewExit | "never";
  report?: string | null;
  noCommit?: boolean;
  worktreeFails?: boolean;
  timesOut?: boolean;
}) {
  const git: string[][] = [];
  const spawned: SpawnSpec[] = [];
  let stopped = 0;
  const deps: TestJobDeps = {
    git: async (args): Promise<GitResult> => {
      git.push(args);
      if (args[0] === "cat-file" && opts.noCommit) return { code: 1, stdout: "", stderr: "" };
      if (args[0] === "fetch" && opts.noCommit) {
        return { code: 128, stdout: "", stderr: "fatal: no such ref" };
      }
      if (args[0] === "worktree" && args[1] === "add" && opts.worktreeFails) {
        return { code: 128, stdout: "", stderr: "fatal: busy" };
      }
      if (args[0] === "rev-parse") return { code: 0, stdout: `${SHA}\n`, stderr: "" };
      return { code: 0, stdout: "", stderr: "" };
    },
    spawn: (spec): PreviewProcess => {
      spawned.push(spec);
      spec.onOutput("1 test ran\n");
      const exited: Promise<PreviewExit> =
        opts.exit === "never"
          ? new Promise(() => undefined)
          : Promise.resolve(opts.exit ?? { code: 0, signal: null });
      return {
        pid: 1,
        started: null,
        exited,
        stop: async () => {
          stopped += 1;
        },
        killNow: () => undefined,
      };
    },
    tempDir: async (prefix) => `/tmp/${prefix}x`,
    remove: async () => undefined,
    readText: async () => opts.report ?? null,
    timer: (_ms, signal) =>
      opts.timesOut
        ? Promise.resolve()
        : new Promise((resolve) => signal.addEventListener("abort", () => resolve())),
    env: {},
  };
  return { deps, git, spawned, stopped: () => stopped };
}

const spec = {
  repo: "/repo",
  headSha: SHA,
  kind: "test" as const,
  command: "pnpm exec vitest run",
  files: [],
  timeoutMs: 60_000,
};

describe("a test job", () => {
  it("runs the command in a detached checkout of the head, with no shell, then removes it", async () => {
    const s = scripted({});
    const result = await new TestJob(spec, s.deps).done;
    expect(result).toMatchObject({ state: "passed", failedFiles: null });
    expect(s.git).toContainEqual([
      "worktree",
      "add",
      "--detach",
      "/tmp/harden-verify-tests-x",
      SHA,
    ]);
    expect(s.git.at(-1)).toEqual(["worktree", "remove", "--force", "/tmp/harden-verify-tests-x"]);
    expect(s.spawned[0]?.argv?.file).toBe("pnpm");
    expect(s.spawned[0]?.cwd).toBe("/tmp/harden-verify-tests-x");
  });

  it("fails with the files Vitest's report named", async () => {
    const report = JSON.stringify({
      testResults: [{ name: "/tmp/harden-verify-tests-x/src/a.test.ts", status: "failed" }],
    });
    const s = scripted({ exit: { code: 1, signal: null }, report });
    const result = await new TestJob(spec, s.deps).done;
    expect(result).toMatchObject({ state: "failed", failedFiles: ["src/a.test.ts"] });
    expect(result.detail).toContain("exited 1");
  });

  it("is skipped, running nothing, when the head's commit or its checkout can't be had", async () => {
    const missing = scripted({ noCommit: true });
    expect(await new TestJob(spec, missing.deps).done).toMatchObject({ state: "skipped" });
    expect(missing.spawned).toEqual([]);
    const busy = scripted({ worktreeFails: true });
    const r = await new TestJob(spec, busy.deps).done;
    expect(r.state).toBe("skipped");
    expect(r.detail).toContain("fatal: busy");
    expect(busy.spawned).toEqual([]);
    expect((await new TestJob({ ...spec, headSha: "main" }, busy.deps).done).state).toBe("skipped");
  });

  it("ends its processes and fails when it runs past its time, or is stopped", async () => {
    const slow = scripted({ exit: "never", timesOut: true });
    const late = await new TestJob(spec, slow.deps).done;
    expect(late).toMatchObject({ state: "failed", detail: "timed out after 1 min" });
    expect(slow.stopped()).toBeGreaterThan(0);
    const held = scripted({ exit: "never" });
    const job = new TestJob(spec, held.deps);
    while (held.spawned.length === 0) await new Promise((r) => setImmediate(r));
    await job.stop();
    expect(await job.done).toMatchObject({ state: "failed", detail: "stopped" });
    expect(held.stopped()).toBeGreaterThan(0);
  });
});
