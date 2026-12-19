import { randomBytes } from "node:crypto";
import {
  HardenVerifyJobState,
  HardenVerifyStarted,
  type VerificationLocalJobResult,
} from "@codeden/contracts";
import { errorMessage } from "../../services/errors";
import type { LocalJobSpec } from "./ports";

/**
 * A local test job in the review session's sandbox (phase 4b), through that session's own runner
 * (`harden.verify.start/status/stop`, the runner's `harden/verify.ts`). The runner is untrusted:
 * only an answer about the job started here (its random `jobId`) counts, and one that doesn't
 * parse, or names another job, is ignored. `request` reaches the session's own runner only (the
 * real port routes by the session), so no other runner's answer can arrive.
 */

/** Send one command to the review session's runner; rejects when it doesn't answer. */
export type SandboxRequest = (
  command: Record<string, unknown>,
  timeoutMs: number,
) => Promise<unknown>;

export interface SandboxJobOptions {
  /** The session's workspace in its sandbox. */
  cwd: string;
  pollMs: number;
  sleep(ms: number): Promise<void>;
  now(): number;
}

/** Status reads in a row the runner may fail before the job counts as gone with it. */
const UNANSWERED_LIMIT = 5;
const REQUEST_TIMEOUT_MS = 60_000;
/** Beyond the job's own timeout, how long the server waits for its answer. */
const ANSWER_GRACE_MS = 5 * 60_000;

export async function runInSandbox(
  request: SandboxRequest,
  spec: LocalJobSpec & { sessionId: string },
  signal: AbortSignal,
  opts: SandboxJobOptions,
): Promise<VerificationLocalJobResult | { gone: string }> {
  const jobId = randomBytes(12).toString("hex");
  const base = { sessionId: spec.sessionId, jobId };
  const stop = () =>
    request({ name: "harden.verify.stop", ...base }, REQUEST_TIMEOUT_MS).catch(() => undefined);
  let started: unknown;
  try {
    started = await request(
      {
        name: "harden.verify.start",
        ...base,
        cwd: opts.cwd,
        kind: spec.kind,
        command: spec.command,
        files: spec.files,
        headSha: spec.headSha,
        timeoutMs: spec.timeoutMs,
      },
      REQUEST_TIMEOUT_MS,
    );
  } catch (error) {
    return { gone: `the sandbox's runner couldn't start the tests: ${errorMessage(error)}` };
  }
  const ok = HardenVerifyStarted.safeParse(started);
  if (!ok.success || ok.data.jobId !== jobId) {
    await stop();
    throw new Error("the sandbox's runner answered about another test job");
  }
  const deadline = opts.now() + spec.timeoutMs + ANSWER_GRACE_MS;
  let unanswered = 0;
  while (!signal.aborted) {
    if (opts.now() >= deadline) {
      await stop();
      return { state: "failed", failedFiles: null, detail: "the sandbox's runner never reported" };
    }
    await opts.sleep(opts.pollMs);
    if (signal.aborted) break;
    let reply: unknown;
    try {
      reply = await request({ name: "harden.verify.status", ...base }, REQUEST_TIMEOUT_MS);
      unanswered = 0;
    } catch (error) {
      unanswered += 1;
      if (unanswered >= UNANSWERED_LIMIT) {
        return { gone: `the sandbox's runner stopped answering: ${errorMessage(error)}` };
      }
      continue;
    }
    const state = HardenVerifyJobState.safeParse(reply);
    // Not an answer about this job: ignored, as if nothing had been said.
    if (!state.success || state.data.jobId !== jobId) continue;
    if (!state.data.known) return { gone: "the sandbox's runner no longer knows the test job" };
    if (state.data.result) return state.data.result;
  }
  await stop();
  return { state: "failed", failedFiles: null, detail: "stopped" };
}
