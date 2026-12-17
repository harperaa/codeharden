import { execFile } from "node:child_process";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { devNull, tmpdir } from "node:os";
import { join } from "node:path";
import type { VerificationLocalJobResult, VerificationLocalTestKind } from "@codeden/contracts";
import { previewEnv, type SpawnPreview, spawnPreview } from "../dev-preview/process";
import { testArgv } from "./argv";
import { failedFilesFromVitestJson } from "./report";

/**
 * One local test job (CodeHarden, `docs/codeharden-verification-mode.md`, "Local tests"): a
 * confirmed command, run on exactly one commit in a detached checkout made for the job and removed
 * after it, never in a session's working tree (its uncommitted changes aren't the head's). The
 * same engine runs a job on this computer (the server) and in a sandbox (the runner's
 * `harden.verify.*`). The command runs with no shell, through the dev preview's spawn, so its
 * processes are ended by the process-family rule only. Git runs with no hook of the repository's.
 */

const SAFE_GIT = [
  "-c",
  `core.hooksPath=${devNull}`,
  "-c",
  "core.fsmonitor=false",
  "-c",
  "submodule.recurse=false",
];
const GIT_TIMEOUT_MS = 120_000;
const FULL_SHA = /^[0-9a-f]{40}$/;
/** The output's tail a result keeps (plain text): the last lines a person reads first. */
const TAIL_CHARS = 1_500;

export interface GitResult {
  code: number | null;
  stdout: string;
  stderr: string;
}

export interface TestJobDeps {
  spawn: SpawnPreview;
  git(args: string[], cwd: string): Promise<GitResult>;
  /** A new empty folder of the job's own. */
  tempDir(prefix: string): Promise<string>;
  remove(dir: string): Promise<void>;
  readText(path: string): Promise<string | null>;
  /** Wait `ms` (the job's timeout); resolves early when `signal` aborts. */
  timer(ms: number, signal: AbortSignal): Promise<void>;
  /** The job's processes' environment. */
  env: NodeJS.ProcessEnv;
}

export interface TestJobSpec {
  /** The repository (or clone) the head's commit is in. */
  repo: string;
  headSha: string;
  kind: VerificationLocalTestKind;
  command: string;
  files: readonly string[];
  timeoutMs: number;
}

function gitWhy(step: string, res: GitResult): string {
  if (res.code === null) return `${step} timed out or couldn't run`;
  const line = res.stderr.trim().split("\n")[0]?.slice(0, 200);
  return `${step} failed (${res.code})${line ? `: ${line}` : ""}`;
}

/** The system's git, files and clock. */
export function systemTestJobDeps(): TestJobDeps {
  return {
    spawn: spawnPreview,
    git: (args, cwd) =>
      new Promise((resolve) => {
        execFile(
          "git",
          [...SAFE_GIT, ...args],
          { cwd, timeout: GIT_TIMEOUT_MS, maxBuffer: 4 * 1024 * 1024, windowsHide: true },
          (error, stdout, stderr) => {
            const code = error ? (typeof error.code === "number" ? error.code : null) : 0;
            resolve({ code, stdout: String(stdout), stderr: String(stderr) });
          },
        );
      }),
    tempDir: (prefix) => mkdtemp(join(tmpdir(), prefix)),
    remove: (dir) => rm(dir, { recursive: true, force: true }).catch(() => undefined),
    readText: (path) => readFile(path, "utf8").catch(() => null),
    timer: (ms, signal) =>
      new Promise<void>((resolve) => {
        const t = setTimeout(resolve, ms);
        signal.addEventListener("abort", () => {
          clearTimeout(t);
          resolve();
        });
      }),
    env: previewEnv({ CI: "1" }),
  };
}

/** A job that runs once; `done` resolves with its result, `stop` ends it early (`failed`). */
export class TestJob {
  readonly done: Promise<VerificationLocalJobResult>;
  private stopRequested = false;
  private stopProcess: (() => Promise<void>) | null = null;
  private readonly abort = new AbortController();

  constructor(
    private readonly spec: TestJobSpec,
    private readonly deps: TestJobDeps,
  ) {
    this.done = this.run().catch(
      (error: unknown): VerificationLocalJobResult => ({
        state: "skipped",
        failedFiles: null,
        detail:
          `the test job couldn't run: ${error instanceof Error ? error.message : String(error)}`.slice(
            0,
            2000,
          ),
      }),
    );
  }

  /** End the job's processes; its result reads as stopped. */
  async stop(): Promise<void> {
    this.stopRequested = true;
    this.abort.abort();
    await this.stopProcess?.();
  }

  private async run(): Promise<VerificationLocalJobResult> {
    const { spec, deps } = this;
    const skipped = (detail: string): VerificationLocalJobResult => ({
      state: "skipped",
      failedFiles: null,
      detail,
    });
    if (!FULL_SHA.test(spec.headSha)) return skipped("the head isn't a full commit id");
    // Checked before anything is made: a command that can't be split never runs.
    testArgv(spec.command, spec.kind, spec.files, null);
    const dir = await deps.tempDir("harden-verify-tests-");
    const reportDir = await deps.tempDir("harden-verify-report-");
    const git = (args: string[], cwd = spec.repo) => deps.git(args, cwd);
    let added = false;
    try {
      const has = await git(["cat-file", "-e", `${spec.headSha}^{commit}`]);
      if (has.code !== 0) {
        const fetched = await git(["fetch", "--quiet", "--no-tags", "origin", spec.headSha]);
        const now = await git(["cat-file", "-e", `${spec.headSha}^{commit}`]);
        if (now.code !== 0) {
          return skipped(
            `the head's commit isn't in the repository (${gitWhy("git fetch", fetched)})`,
          );
        }
      }
      const made = await git(["worktree", "add", "--detach", dir, spec.headSha]);
      if (made.code !== 0) {
        return skipped(
          `the tests' checkout of the head couldn't be made (${gitWhy("git worktree add", made)})`,
        );
      }
      added = true;
      const head = await git(["rev-parse", "HEAD"], dir);
      if (head.code !== 0 || head.stdout.trim() !== spec.headSha) {
        return skipped("the tests' checkout isn't the head's commit");
      }
      if (this.stopRequested) return { state: "failed", failedFiles: null, detail: "stopped" };
      return await this.exec(dir, join(reportDir, "vitest.json"));
    } finally {
      const removed = added ? await git(["worktree", "remove", "--force", dir]) : null;
      await deps.remove(dir);
      await deps.remove(reportDir);
      if (added && removed?.code !== 0) await git(["worktree", "prune"]);
    }
  }

  private async exec(dir: string, reportFile: string): Promise<VerificationLocalJobResult> {
    const { spec, deps } = this;
    const argv = testArgv(spec.command, spec.kind, spec.files, reportFile);
    let output = "";
    const proc = deps.spawn({
      command: [argv.file, ...argv.args].join(" "),
      argv,
      cwd: dir,
      env: deps.env,
      onOutput: (text) => {
        output = (output + text).slice(-TAIL_CHARS * 4);
      },
    });
    this.stopProcess = () => proc.stop();
    // The timer ends with the job: a stop aborts it, and so does the exit below.
    const exit = await Promise.race([
      proc.exited,
      deps.timer(spec.timeoutMs, this.abort.signal).then(() => null),
    ]);
    if (exit === null) {
      await proc.stop();
      const why = this.stopRequested
        ? "stopped"
        : `timed out after ${Math.round(spec.timeoutMs / 60_000)} min`;
      return { state: "failed", failedFiles: null, detail: why };
    }
    this.abort.abort();
    const tail = output.trim().slice(-TAIL_CHARS);
    if (exit.error) {
      return { state: "failed", failedFiles: null, detail: `couldn't start: ${exit.error}` };
    }
    if (exit.code === 0) return { state: "passed", failedFiles: null, detail: tail };
    const report = await deps.readText(reportFile);
    return {
      state: "failed",
      failedFiles: report ? failedFilesFromVitestJson(report, dir) : null,
      detail: `exited ${exit.code ?? exit.signal ?? "?"}${tail ? `: ${tail}` : ""}`.slice(0, 2000),
    };
  }
}
