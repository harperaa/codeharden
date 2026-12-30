import type {
  DevPreviewSandbox,
  HardenPreviewRunState,
  HardenPreviewStartCommand,
  RunnerCommand,
} from "@codeden/contracts";
import type { SandboxPreviewPort } from "../../src/services/dev-preview/sandbox-port";
import type { RunnerPort } from "../../src/services/runner-port";
import { createPreviewEnv, type PreviewEnv } from "./dev-preview-env";

/**
 * A session's sandbox runner, scripted (cloud sandboxes C5): it records every command the dev
 * preview sends and answers as a test decides, so a test can play an untrusted runner.
 */
export class ScriptedPreviewRunner implements RunnerPort {
  connected = true;
  readonly sent: RunnerCommand[] = [];
  /** The runs it was asked to start, by run id. */
  readonly runs = new Map<string, HardenPreviewStartCommand>();
  /** Answers `harden.preview.start`; by default the range's first ports. */
  onStart: (cmd: HardenPreviewStartCommand) => unknown = (cmd) => ({
    run: cmd.run,
    ports: Array.from({ length: cmd.portCount }, (_, i) => cmd.portRange.from + i),
  });
  /** Answers `harden.preview.status`; by default "starting", known. */
  onStatus: (run: string, since: number) => unknown = (run) => state(run, {});
  /** Makes every request fail, as an unreachable runner does. */
  fail: Error | null = null;

  isConnected = () => this.connected;
  runnerId = () => "rn-sandbox";
  providers = () => [];
  mcpProxyUrl = () => null;
  waitForConnection = async () => this.connected;
  remote = () => ({ backend: "docker" as const, platform: "linux" });

  // biome-ignore lint/suspicious/noExplicitAny: a scripted runner answers whatever it is told
  async request(command: any): Promise<any> {
    this.sent.push(command as RunnerCommand);
    if (this.fail) throw this.fail;
    if (command.name === "harden.preview.start") {
      this.runs.set(command.run, command);
      return this.onStart(command);
    }
    if (command.name === "harden.preview.status") return this.onStatus(command.run, command.since);
    if (command.name === "harden.preview.stop") {
      const known = this.runs.delete(command.run);
      return { stopped: known };
    }
    throw new Error(`unexpected ${command.name}`);
  }

  names(): string[] {
    return this.sent.map((c) => c.name);
  }
}

/** A runner's status answer for `run`, known, with `over`. */
export function state(run: string, over: Partial<HardenPreviewRunState>): HardenPreviewRunState {
  return {
    run,
    known: true,
    status: "starting",
    url: null,
    message: null,
    lines: [],
    next: 0,
    partial: null,
    gateIdleMs: null,
    ...over,
  };
}

export interface SandboxPreviewEnv extends PreviewEnv {
  /** Each sandboxed session's scripted runner. */
  runners: Map<string, ScriptedPreviewRunner>;
  /** Sessions woken before their preview started, in order. */
  woken: string[];
  /** Thrown by the wake of the next start, once (the spending cap, say). */
  wakeRefusal: { error: Error | null };
  /** An agent session in a sandbox, with a clone at a path its runner chose. */
  addSandboxed(id: string, projectId: string, label?: string): ScriptedPreviewRunner;
}

export function createSandboxPreviewEnv(): SandboxPreviewEnv {
  const runners = new Map<string, ScriptedPreviewRunner>();
  const labels = new Map<string, DevPreviewSandbox>();
  const woken: string[] = [];
  const wakeRefusal: { error: Error | null } = { error: null };
  const port: SandboxPreviewPort = {
    of: (sessionId) => labels.get(sessionId) ?? null,
    runner: (sessionId) => {
      const runner = runners.get(sessionId);
      if (!runner) throw new Error(`no runner for ${sessionId}`);
      return runner;
    },
    wake: (sessionId) => {
      woken.push(sessionId);
      const error = wakeRefusal.error;
      wakeRefusal.error = null;
      return error ? Promise.reject(error) : undefined;
    },
  };
  const env = createPreviewEnv({ overrides: { sandbox: port, sandboxPollEveryMs: 0 } });
  return {
    ...env,
    runners,
    woken,
    wakeRefusal,
    addSandboxed(id, projectId, label = "Docker") {
      env.addSession(id, projectId, { worktreePath: null, cwd: `/sandbox/ws/${id}` });
      env.sandboxed.add(id);
      labels.set(id, { label });
      const runner = new ScriptedPreviewRunner();
      runners.set(id, runner);
      return runner;
    },
  };
}
