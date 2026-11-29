import {
  type CloudBackendId,
  HARDEN_RUNNER_LOG_MAX_BYTES,
  HARDEN_RUNNER_LOG_MAX_LINES,
  type HardenRunnerLog,
  redactAndCount,
} from "@codeden/contracts";
import { notFound, ServiceError } from "../../services/errors";
import type { HardenSandboxService } from "./wrapper";

/**
 * The Sandboxes page's runner log (phase C8): a sandbox runner's own output, read on demand
 * through the driver (`runnerLog`, capability `processLogs`), never kept by the server. It is
 * bounded (the stream is read for a moment, then ended; the newest lines and bytes kept) and
 * redacted: every value the server knows is secret (the provider keys and tokens stored for
 * sandboxes, the GitHub token; the driver scrubs its own), then the shared rules for anything
 * that looks like a token. A stopped sandbox isn't woken for it.
 */

/** How long the stream is read before it is ended (it lasts as long as the runner runs). */
export const RUNNER_LOG_READ_MS = 2_000;

export interface RunnerLogDeps {
  sandboxes: HardenSandboxService;
  /** Values to hide wherever they appear (read from the keychain for each read). */
  known: () => Promise<string[]>;
  /** Ends the read after `ms` (tests give one that doesn't wait on real time). */
  after?: (ms: number, end: () => void) => void;
  now?: () => number;
}

export async function readRunnerLog(
  deps: RunnerLogDeps,
  backendId: CloudBackendId,
  name: string,
): Promise<HardenRunnerLog> {
  const backend = await deps.sandboxes.cloud.backend(backendId);
  if (!backend) throw notFound(`No ${backendId} backend here`, "unknown_backend");
  const runnerLog = backend.driver.runnerLog;
  if (!backend.driver.capabilities().processLogs || !runnerLog) {
    throw new ServiceError(
      400,
      "not_available",
      `${backend.driver.label} doesn't keep its runner's output`,
    );
  }
  const listed = (await backend.listOwn()).find((s) => s.name === name);
  if (!listed) throw notFound("No such sandbox of this install", "sandbox_not_found");
  if (listed.state !== "running") {
    throw new ServiceError(
      409,
      "sandbox_stopped",
      "The sandbox isn't running: its runner's output went with its run, and reading it doesn't wake it",
    );
  }
  const abort = new AbortController();
  (deps.after ?? ((ms, end) => setTimeout(end, ms).unref?.()))(RUNNER_LOG_READ_MS, () =>
    abort.abort(),
  );
  let text = "";
  let truncated = false;
  try {
    for await (const chunk of runnerLog.call(backend.driver, name, abort.signal)) {
      text += chunk;
      if (text.length > HARDEN_RUNNER_LOG_MAX_BYTES * 2) {
        text = text.slice(-HARDEN_RUNNER_LOG_MAX_BYTES);
        truncated = true;
      }
      if (abort.signal.aborted) break;
    }
  } catch (error) {
    if (!abort.signal.aborted) throw error;
  } finally {
    abort.abort();
  }
  const { text: clean, count } = redactAndCount(text, { known: await deps.known() });
  let lines = clean.split(/\r?\n/);
  if (lines.at(-1) === "") lines.pop();
  if (lines.length > HARDEN_RUNNER_LOG_MAX_LINES) {
    lines = lines.slice(-HARDEN_RUNNER_LOG_MAX_LINES);
    truncated = true;
  }
  while (lines.join("\n").length > HARDEN_RUNNER_LOG_MAX_BYTES && lines.length > 1) {
    lines.shift();
    truncated = true;
  }
  return {
    backend: backendId,
    name,
    lines: lines.map((line) => (line.length > 4000 ? `${line.slice(0, 3999)}…` : line)),
    truncated,
    redacted: count,
    readAt: new Date(deps.now?.() ?? Date.now()).toISOString(),
  };
}
