import { spawn } from "node:child_process";
import {
  type ExecOptions,
  type ExecResult,
  mergeEnv,
  resolveTool,
  runTool,
} from "../../services/exec";

/**
 * How Prod preview runs its git (`docs/codeharden-prod-preview.md`, "Where the base comes from"):
 * each call in a process group of its own, so a call that times out, is cancelled or gives too
 * much output is ended with everything it started (a `upload-pack`, a fetch git started by
 * itself), not only its first process. And once the call has exited, whatever it left in its group
 * is ended too: nothing a check started outlives it.
 */

export interface GroupExecOptions extends ExecOptions {
  /** Cancels the call: its whole group is ended, and it resolves as failed. */
  signal?: AbortSignal;
  /**
   * Written to the call's standard input, which is then closed (none when absent). Long lists
   * (object ids, refspecs) go here, never on the command line, which has a size limit.
   */
  input?: string;
  /**
   * How standard output is decoded. `latin1` keeps every byte as one character, so
   * `Buffer.from(stdout, "latin1")` gives back the exact bytes (for output that isn't all text,
   * such as `cat-file --batch`). Default `utf8`.
   */
  stdoutEncoding?: "utf8" | "latin1";
}

/** An `Exec` that can be cancelled; any `Exec` is one (it ignores the signal). */
export type GroupExec = (
  command: string,
  args: string[],
  opts?: GroupExecOptions,
) => Promise<ExecResult>;

/** End every process in the group `pgid` leads. Never a group the app didn't start. */
function killGroup(pgid: number | undefined): void {
  if (!pgid || pgid <= 1) return;
  try {
    process.kill(-pgid, "SIGKILL");
  } catch {
    // Already gone.
  }
}

export const groupExec: GroupExec = (command, args, opts = {}) => {
  // Prod preview is refused on Windows; there the shared helper is used as it is.
  if (process.platform === "win32" && opts.input === undefined) return runTool(command, args, opts);
  const env = mergeEnv(process.env, opts.env);
  const resolved = resolveTool(command, env);
  const empty = { stdout: "", stderr: "", timedOut: false };
  if (!resolved) return Promise.resolve({ ...empty, code: null, notFound: true, path: null });
  if (opts.signal?.aborted) {
    return Promise.resolve({
      ...empty,
      stderr: "cancelled",
      code: null,
      notFound: false,
      path: resolved,
    });
  }
  const max = opts.maxOutput ?? 1024 * 1024;

  return new Promise((resolve) => {
    let stdout = "";
    let stderr = "";
    let timedOut = false;
    let settled = false;
    let child: ReturnType<typeof spawn>;
    try {
      child = spawn(resolved, args, {
        cwd: opts.cwd,
        env: mergeEnv(env, {
          NO_COLOR: "1",
          FORCE_COLOR: "0",
          GIT_TERMINAL_PROMPT: "0",
          GCM_INTERACTIVE: "never",
        }),
        // A process group of its own, led by the child: `killGroup` ends all of it.
        detached: process.platform !== "win32",
        stdio: [opts.input === undefined ? "ignore" : "pipe", "pipe", "pipe"],
      });
    } catch (error) {
      // It couldn't be started at all (too long a command line, say): a failed call.
      const message = error instanceof Error ? error.message : String(error);
      resolve({ ...empty, stderr: message, code: null, notFound: false, path: resolved });
      return;
    }
    const pgid = child.pid;
    const finish = (code: number | null) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      opts.signal?.removeEventListener("abort", cancel);
      resolve({ code, stdout, stderr, notFound: false, timedOut, path: resolved });
    };
    const end = (why: string) => {
      stderr += stderr ? `\n${why}` : why;
      killGroup(pgid);
      finish(null);
    };
    const cancel = () => end("cancelled");
    const timer = setTimeout(() => {
      timedOut = true;
      end("timed out");
    }, opts.timeoutMs ?? 15_000);
    opts.signal?.addEventListener("abort", cancel, { once: true });
    const take = (stream: "out" | "err") => (d: string) => {
      if (stream === "out" && stdout.length < max) stdout += d;
      if (stream === "err" && stderr.length < max) stderr += d;
      // Cut off: nothing more is read, and the rest of the call is ended.
      if (stdout.length >= max || stderr.length >= max) {
        killGroup(pgid);
        finish(null);
      }
    };
    child.stdout?.setEncoding(opts.stdoutEncoding ?? "utf8").on("data", take("out"));
    child.stderr?.setEncoding("utf8").on("data", take("err"));
    if (opts.input !== undefined && child.stdin) {
      // A call that ends before reading all of it: its answer (or failure) says what happened.
      child.stdin.on("error", () => undefined);
      child.stdin.end(opts.input);
    }
    child.on("error", (error) => {
      stderr += error.message;
      finish(null);
    });
    // Whatever it left behind in its group ends with it (its group id stays its own while any
    // process of the group is left, so this reaches only what it started).
    child.on("exit", () => killGroup(pgid));
    child.on("close", (code) => finish(code));
  });
};
