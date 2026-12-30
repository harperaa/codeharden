import { mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import type { ModelInfo } from "@codeden/contracts";
import { startAgent } from "../acp/process";
import type { AcpInitializeResult } from "../acp/protocol";
import { AcpRpcError, METHOD_NOT_FOUND } from "../acp/rpc";
import { agentEnv } from "../util/agent-env";
import { type ResolvedCommand, runCommand } from "../util/exec";
import { parseAntigravityModels } from "./models";

/** The arguments that start Antigravity CLI's ACP server. */
export const ANTIGRAVITY_ACP_ARGS = ["acp", "--process-per-session"] as const;

/** What a short-lived `agy acp` showed. */
export interface AntigravityProbe {
  /** The CLI answered `initialize` with ACP version 1. */
  acp: boolean;
  /** What it reported in `initialize` (its capabilities). */
  info?: AcpInitializeResult;
  /** The account's models, when the CLI could list them. */
  models?: ModelInfo[];
}

/** A folder of CodeDen's own to run the probe in, so it never touches a project. */
function scratchDir(): string {
  const dir = path.join(tmpdir(), "codeden-antigravity-probe");
  try {
    mkdirSync(dir, { recursive: true });
  } catch {
    // The probe still runs, in the runner's own folder.
  }
  return dir;
}

/**
 * Start `agy acp` once and check it answers `initialize` with ACP version 1, and ask the CLI for
 * the account's models (`agy models`). Only the handshake runs. Opening a session could start
 * user-configured hooks and MCP servers. Never throws.
 */
export async function probeAntigravity(
  exe: ResolvedCommand,
  opts: { timeoutMs?: number } = {},
): Promise<AntigravityProbe> {
  const [shown, models] = await Promise.all([handshake(exe, opts), listModels(exe, opts)]);
  return { ...shown, ...(models.length ? { models } : {}) };
}

/** Empty when the CLI is too old to list them, isn't signed in or doesn't answer in time. */
async function listModels(
  exe: ResolvedCommand,
  opts: { timeoutMs?: number },
): Promise<ModelInfo[]> {
  const run = await runCommand(exe, ["models"], {
    env: agentEnv(),
    timeoutMs: opts.timeoutMs ?? 15_000,
  }).catch(() => undefined);
  return run?.code === 0 ? parseAntigravityModels(run.stdout) : [];
}

async function handshake(
  exe: ResolvedCommand,
  opts: { timeoutMs?: number },
): Promise<AntigravityProbe> {
  try {
    const started = await startAgent(
      exe,
      {
        onNotification: () => {},
        onRequest: async () => {
          throw new AcpRpcError(METHOD_NOT_FOUND, "not supported");
        },
        onExit: () => {},
      },
      {
        args: ANTIGRAVITY_ACP_ARGS,
        label: "Antigravity CLI",
        cwd: scratchDir(),
        timeoutMs: opts.timeoutMs ?? 20_000,
      },
    );
    await started.rpc.close();
    return { acp: true, info: started.info };
  } catch {
    // A third-party process may print sensitive data. Never surface its output in setup.
    return { acp: false };
  }
}
