import { PassThrough } from "node:stream";
import type { LinkProcess } from "../../../../runner/transport-exec";
import { deadline } from "./deadline";
import type { VercelCommand } from "./port";

/** The most one `writeStdin` request carries; a bigger burst goes in several, in order. */
export const STDIN_BATCH_MAX = 1024 * 1024;

/** The most that may wait to be written before the link gives up (review of C7, M8). */
export const PENDING_MAX = 64 * 1024 * 1024;

/**
 * The link to a runner in a Vercel sandbox (`docs/codeharden-cloud-sandboxes.md` §4): a detached
 * `codeden runner-link` with its stdin held open. Frames to the runner go through `writeStdin`,
 * one request at a time, carrying everything written since the last one (a burst of acks costs
 * one round trip; the SDK resends a request by its byte offset and retries a rate-limited one).
 * Frames from the runner come from the command's `logs()`. Nothing listens anywhere: every
 * request is the server's own outbound HTTPS to Vercel's API.
 *
 * Synchronous like upstream's `ExecLinkConfig.start`: the streams are returned at once and the
 * command is started behind them (`open`). A link that can't open, a write that fails for good,
 * or a command that ends closes the streams and reports `onExit(null)` (killed, or never started)
 * or the command's exit code; the runner client then links again, and the runner resumes from
 * its journal by sequence.
 */
export function vercelLink(opts: {
  open: () => Promise<VercelCommand>;
  log?: (line: string) => void;
  /** Cleans a line of the credential before it goes on the link's stderr (the driver's scrub). */
  scrub?: (text: string) => string;
}): LinkProcess {
  const stdin = new PassThrough();
  const stdout = new PassThrough();
  const stderr = new PassThrough();
  const abort = new AbortController();
  const listeners: Array<(code: number | null) => void> = [];
  let exited: { code: number | null } | null = null;
  let command: VercelCommand | null = null;
  let pending: Buffer[] = [];
  let pendingBytes = 0;
  let writing = false;

  const finish = (code: number | null) => {
    if (exited) return;
    exited = { code };
    abort.abort();
    stdin.destroy();
    if (!stdout.writableEnded) stdout.end();
    if (!stderr.writableEnded) stderr.end();
    const report = () => {
      for (const listener of listeners.splice(0)) listener(code);
    };
    // Called once its output has been read, as for a local child process.
    if (stdout.readableEnded) report();
    else {
      stdout.once("end", report);
      stdout.resume();
    }
  };

  const kill = (why: string | null) => {
    if (why) opts.log?.(why);
    const running = command;
    if (running && !exited) void running.kill("SIGKILL").catch(() => undefined);
    finish(null);
  };

  /** Send what accumulated, one request at a time, in order. */
  const pump = () => {
    if (writing || !command || exited || pendingBytes === 0) return;
    const all = Buffer.concat(pending);
    const batch = all.subarray(0, STDIN_BATCH_MAX);
    const rest = all.subarray(batch.length);
    pending = rest.length > 0 ? [rest] : [];
    pendingBytes = rest.length;
    writing = true;
    // Bytes, never text: a cut at the batch's edge can fall inside a UTF-8 character, which the
    // runner reassembles from the bytes as they arrive (review of C7, I1).
    deadline(command.writeStdin(new Uint8Array(batch)), "A write to the runner")
      .then(() => {
        writing = false;
        pump();
      })
      .catch(() => {
        writing = false;
        // A failed write may have delivered part of its batch, and the SDK refuses every later
        // one: this link is done. Its runner resumes by sequence on the next link.
        kill("vercel link: a write to the runner failed; linking again");
      });
  };

  stdin.on("data", (chunk: Buffer | string) => {
    const buffer = typeof chunk === "string" ? Buffer.from(chunk) : chunk;
    pending.push(buffer);
    pendingBytes += buffer.length;
    // Bounded: a link that can't keep up is ended; the runner resumes by sequence on the next.
    if (pendingBytes > PENDING_MAX) {
      kill("vercel link: more than 64 MiB waiting to be written; linking again");
      return;
    }
    pump();
  });
  stdin.on("error", () => undefined);

  const read = async (cmd: VercelCommand) => {
    try {
      for await (const line of cmd.logs(abort.signal)) {
        if (exited) return;
        (line.stream === "stderr" ? stderr : stdout).write(line.data);
      }
    } catch {
      if (exited) return;
    }
    if (exited) return;
    // Its output ended: the command did. Its exit code, when the API gives one in time.
    const code = await cmd
      .wait(AbortSignal.timeout(10_000))
      .then((r) => r.exitCode)
      .catch(() => null);
    finish(code);
  };

  void opts
    .open()
    .then((cmd) => {
      if (exited) {
        void cmd.kill("SIGKILL").catch(() => undefined);
        return;
      }
      command = cmd;
      void read(cmd);
      pump();
    })
    .catch((error: unknown) => {
      const why = `vercel link: couldn't start: ${error instanceof Error ? error.message : error}`;
      opts.log?.(why);
      // On its stderr too: the link's last line is why it ended, which the runner client keeps
      // as its last error and a start that times out reports (it was only in the server's log).
      if (!stderr.writableEnded) stderr.write(`${(opts.scrub ?? ((t) => t))(why)}\n`);
      finish(null);
    });

  return {
    stdin,
    stdout,
    stderr,
    kill: () => kill(null),
    onExit(listener) {
      if (exited && stdout.readableEnded) listener(exited.code);
      else listeners.push(listener);
    },
  };
}
