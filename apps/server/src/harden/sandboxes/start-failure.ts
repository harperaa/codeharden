import { redactAndCount } from "@codeden/contracts";
import { BackendError } from "../../execution/backend";
import { errorMessage, ServiceError } from "../../services/errors";
import type { CloudExecutionBackend } from "./backend";

/**
 * Why a cloud sandbox's runner didn't answer, said where a person reads it (the session's failed
 * notice and its Inbox card), not only in the server's log: the step that failed, the link's last
 * error, and the runner command's own output, read before the sandbox is removed (its output
 * goes with it). Everything shown is redacted: the values the server holds as secret, their
 * pieces (a pasted token broken over two lines), and the shared rules for anything token-like.
 */

/** How long the runner's output is read (its stream lasts as long as the runner runs). */
export const START_OUTPUT_READ_MS = 3_000;
/** The most lines of the runner's output a message carries, and the most characters of each. */
export const START_OUTPUT_LINES = 15;
const LINE_CHARS = 300;
/** The most characters of the runner's output and of the link's error in one message. */
const OUTPUT_CHARS = 2_500;
const LINK_ERROR_CHARS = 500;

/**
 * A sandbox start's failure, naming the step it failed at. A `ServiceError` (a refusal that says
 * why, with its status and code) and a handshake timeout (which names its step) pass unchanged.
 */
export function atStep(error: unknown, step: string): unknown {
  if (error instanceof ServiceError) return error;
  const message = errorMessage(error);
  if (/^The runner in \S+ did not answer within/.test(message)) return error;
  const code = error instanceof BackendError ? error.code : undefined;
  return new BackendError(`Starting the session's sandbox failed while ${step}: ${message}`, code);
}

/** The runner's output, or why it couldn't be read. */
export type RunnerStartOutput = { lines: string[] } | { unreadable: string };

/** The known secrets, and each of their pieces long enough to be one (split at whitespace). */
export function redactionValues(known: string[]): string[] {
  const out = new Set<string>();
  for (const value of known) {
    if (!value) continue;
    out.add(value);
    for (const piece of value.split(/\s+/)) if (piece.length >= 8) out.add(piece);
  }
  return [...out];
}

/** `text` with every known value (and piece) and anything token-like masked. */
export function redactStartText(text: string, known: string[]): string {
  return redactAndCount(text, { known: redactionValues(known) }).text;
}

/**
 * The runner command's output in sandbox `name`: its last lines, redacted. Read through the
 * driver's `runnerLog` for at most `readMs`; a driver that keeps none says so.
 */
export async function readRunnerStartOutput(
  backend: CloudExecutionBackend,
  name: string,
  known: string[],
  opts: { readMs?: number; after?: (ms: number, end: () => void) => void } = {},
): Promise<RunnerStartOutput> {
  const runnerLog = backend.driver.runnerLog;
  if (!backend.driver.capabilities().processLogs || !runnerLog) {
    return { unreadable: `${backend.driver.label} doesn't keep its runner's output` };
  }
  const abort = new AbortController();
  const after = opts.after ?? ((ms, end) => setTimeout(end, ms).unref?.());
  after(opts.readMs ?? START_OUTPUT_READ_MS, () => abort.abort());
  let text = "";
  try {
    for await (const chunk of runnerLog.call(backend.driver, name, abort.signal)) {
      // Only the end is kept: a runner that printed a lot is cut from the front.
      text = (text + chunk).slice(-OUTPUT_CHARS * 4);
      if (abort.signal.aborted) break;
    }
  } catch (error) {
    if (!abort.signal.aborted) {
      return { unreadable: redactStartText(errorMessage(error), known).slice(0, LINE_CHARS) };
    }
  } finally {
    abort.abort();
  }
  const lines = redactStartText(text, known)
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean)
    .slice(-START_OUTPUT_LINES)
    .map((line) => (line.length > LINE_CHARS ? `${line.slice(0, LINE_CHARS - 1)}…` : line));
  return { lines };
}

/**
 * The message for a runner that didn't answer: the step, the link's last error and the runner's
 * output, each redacted and bounded.
 */
export function runnerStartMessage(p: {
  name: string;
  seconds: number;
  /** What the start was doing: "starting the session" or "waking the sandbox". */
  during: string;
  lastLinkError: string | null;
  output: RunnerStartOutput;
  known: string[];
}): string {
  const parts = [
    `The runner in ${p.name} did not answer within ${p.seconds} s (${p.during}, waiting for the runner's handshake over the link).`,
  ];
  if (p.lastLinkError) {
    const why = redactStartText(p.lastLinkError, p.known).slice(0, LINK_ERROR_CHARS);
    parts.push(`Last link attempt: ${why.replace(/\.$/, "")}.`);
  } else {
    parts.push("No link attempt reported an error.");
  }
  if ("unreadable" in p.output) {
    const why = redactStartText(p.output.unreadable, p.known).replace(/\.$/, "");
    parts.push(`The runner's own output couldn't be read: ${why}.`);
  } else if (p.output.lines.length === 0) {
    parts.push("The runner printed nothing.");
  } else {
    let shown = redactStartText(p.output.lines.join(" ⏎ "), p.known);
    if (shown.length > OUTPUT_CHARS) shown = `…${shown.slice(-OUTPUT_CHARS)}`;
    parts.push(`The runner's own output (last lines): ${shown}`);
  }
  return parts.join(" ");
}

/**
 * Wait for `start` (the runner client's handshake) for `ms`. On time it resolves; any other
 * failure is passed on as it is. On the deadline the runner's output is read while the sandbox
 * still exists, and the error says the step, the link's last error and that output.
 */
export async function awaitRunnerHandshake(p: {
  backend: CloudExecutionBackend;
  name: string;
  start: Promise<void>;
  ms: number;
  during: string;
  lastLinkError: () => string | null;
  known: () => Promise<string[]>;
  log?: (message: string) => void;
}): Promise<void> {
  const late = Symbol("late");
  let timer: NodeJS.Timeout | undefined;
  const deadline = new Promise<typeof late>((resolve) => {
    timer = setTimeout(() => resolve(late), p.ms);
  });
  // The start keeps running after a timeout (its caller stops it); its rejection is handled.
  p.start.catch(() => undefined);
  const won = await Promise.race([p.start.then(() => null), deadline]).finally(() =>
    clearTimeout(timer),
  );
  if (won !== late) return;
  const lastLinkError = p.lastLinkError();
  const known = await p.known().catch(() => [] as string[]);
  const output = await readRunnerStartOutput(p.backend, p.name, known).catch(
    (error: unknown): RunnerStartOutput => ({
      unreadable: redactStartText(errorMessage(error), known).slice(0, LINE_CHARS),
    }),
  );
  const message = runnerStartMessage({
    name: p.name,
    seconds: Math.round(p.ms / 1000),
    during: p.during,
    lastLinkError,
    output,
    known,
  });
  p.log?.(`sandboxes: ${message}`);
  throw new BackendError(message);
}
