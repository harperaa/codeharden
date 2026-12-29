import { PassThrough } from "node:stream";
import { runRunnerLink } from "@codeden/runner/link";
import type { LinkProcess } from "../../../runner/transport-exec";

/**
 * The link of a fake sandbox: `codeden runner-link`'s own code, run in this process over
 * in-memory pipes and shaped like a link process. `kill()` drops its socket at once, as killing
 * the process would; `onExit` reports null then (otherwise the link's exit code) after its
 * output has been read.
 */
export function inProcessLink(home: string): LinkProcess {
  const stdin = new PassThrough();
  const stdout = new PassThrough();
  const stderr = new PassThrough();
  const abort = new AbortController();
  let exit: { code: number | null } | undefined;
  const listeners: Array<(code: number | null) => void> = [];
  void runRunnerLink({ home, stdin, stdout, stderr, signal: abort.signal }).then((code) => {
    const reported = abort.signal.aborted ? null : code;
    stdout.once("end", () => {
      exit = { code: reported };
      for (const listener of listeners.splice(0)) listener(reported);
    });
    stdout.end();
    stderr.end();
  });
  return {
    stdin,
    stdout,
    stderr,
    kill: () => abort.abort(),
    onExit: (listener) => {
      if (exit) listener(exit.code);
      else listeners.push(listener);
    },
  };
}

/** The link to a sandbox that isn't running: it ends at once, as a refused exec would. */
export function deadLink(): LinkProcess {
  const stdout = new PassThrough();
  stdout.end();
  return {
    stdin: new PassThrough(),
    stdout,
    stderr: null,
    kill: () => undefined,
    onExit: (listener) => setImmediate(() => listener(1)),
  };
}
