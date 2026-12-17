import { mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  type HardenVerifyJobState,
  type HardenVerifyStartCommand,
  RunnerCommand,
} from "@codeden/contracts";
import type { PreviewExit, PreviewProcess, SpawnSpec } from "@codeden/providers";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { RunnerCore } from "../src/commands";
import { closeHardenVerifyJobs, executeHardenVerify, hardenVerifySeam } from "../src/harden/verify";

/**
 * Verification's local test job in a sandbox (phase 4b): the runner runs the server's confirmed
 * command in a detached checkout of the head, from the session's clone, and answers only about
 * the job it was asked to start. Scripted git and processes: nothing real runs.
 */

class ScriptedProcess implements PreviewProcess {
  stopped = false;
  readonly pid = 9000;
  readonly started = null;
  private end!: (exit: PreviewExit) => void;
  readonly exited = new Promise<PreviewExit>((resolve) => {
    this.end = resolve;
  });
  constructor(readonly spec: SpawnSpec) {}
  exit(code: number): void {
    this.end({ code, signal: null });
  }
  async stop(): Promise<void> {
    this.stopped = true;
    this.end({ code: null, signal: "SIGTERM" });
  }
  killNow(): void {
    this.stopped = true;
  }
}

const SHA = "c".repeat(40);
const JOB = "0123456789abcdef0123";
const SESSION = "sess-1";

let home: string;
let clone: string;
let procs: ScriptedProcess[];
let git: Array<{ args: string[]; cwd: string }>;
let core: RunnerCore;

const start = (over: Partial<HardenVerifyStartCommand> = {}): HardenVerifyStartCommand => ({
  name: "harden.verify.start",
  sessionId: SESSION,
  jobId: JOB,
  cwd: clone,
  kind: "testRelated",
  command: "pnpm exec vitest related --run {files}",
  files: ["src/a.ts"],
  headSha: SHA,
  timeoutMs: 60_000,
  ...over,
});

const status = (jobId = JOB, sessionId = SESSION) =>
  executeHardenVerify(core, {
    name: "harden.verify.status",
    sessionId,
    jobId,
  }) as Promise<HardenVerifyJobState>;

const tick = () => new Promise((resolve) => setImmediate(resolve));

beforeEach(() => {
  home = realpathSync(mkdtempSync(join(tmpdir(), "harden-verify-")));
  clone = join(home, "ws", "clone-1");
  mkdirSync(clone, { recursive: true });
  procs = [];
  git = [];
  let dirs = 0;
  hardenVerifySeam(home, {
    git: async (args, cwd) => {
      git.push({ args, cwd });
      return { code: 0, stdout: args[0] === "rev-parse" ? SHA : "", stderr: "" };
    },
    spawn: (spec) => {
      const proc = new ScriptedProcess(spec);
      procs.push(proc);
      return proc;
    },
    tempDir: async (prefix) => join(home, `${prefix}${dirs++}`),
    remove: async () => undefined,
    readText: async () => null,
    timer: (_ms, signal) =>
      new Promise((resolve) => signal.addEventListener("abort", () => resolve())),
    env: {},
  });
  core = { home, backend: "docker" } as RunnerCore;
});

afterEach(async () => {
  await closeHardenVerifyJobs(core);
  hardenVerifySeam(home, null);
  rmSync(home, { recursive: true, force: true });
});

describe("harden.verify.* on a sandbox runner", () => {
  it("runs the confirmed command, files as their own arguments, in a checkout of the head", async () => {
    expect(RunnerCommand.safeParse(start()).success).toBe(true);
    expect(await executeHardenVerify(core, start())).toEqual({ jobId: JOB });
    while (procs.length === 0) await tick();
    expect(git.find((g) => g.args[0] === "worktree")).toMatchObject({
      args: ["worktree", "add", "--detach", join(home, "harden-verify-tests-0"), SHA],
      cwd: clone,
    });
    expect(procs[0]?.spec.argv).toEqual({
      file: "pnpm",
      args: expect.arrayContaining(["exec", "vitest", "related", "--run", "src/a.ts"]),
    });
    expect(await status()).toEqual({ jobId: JOB, known: true, result: null });
    procs[0]?.exit(0);
    await tick();
    await tick();
    expect((await status()).result).toMatchObject({ state: "passed" });
  });

  it("answers about no other job, and stops its own by the process-family rule", async () => {
    await executeHardenVerify(core, start());
    while (procs.length === 0) await tick();
    expect(await status("f".repeat(20))).toEqual({
      jobId: "f".repeat(20),
      known: false,
      result: null,
    });
    expect((await status(JOB, "sess-2")).known).toBe(false);
    expect(
      await executeHardenVerify(core, {
        name: "harden.verify.stop",
        sessionId: SESSION,
        jobId: "f".repeat(20),
      }),
    ).toEqual({ stopped: false });
    expect(
      await executeHardenVerify(core, {
        name: "harden.verify.stop",
        sessionId: SESSION,
        jobId: JOB,
      }),
    ).toEqual({ stopped: true });
    expect(procs[0]?.stopped).toBe(true);
    expect((await status()).known).toBe(false);
  });

  it("runs only from a session's own workspace, and never on the app's own computer", async () => {
    await expect(executeHardenVerify(core, start({ cwd: tmpdir() }))).rejects.toThrow(
      "session's own workspace",
    );
    await expect(
      executeHardenVerify({ home, backend: "local" } as RunnerCore, start()),
    ).rejects.toThrow("run by the app");
    expect(procs).toEqual([]);
  });
});
