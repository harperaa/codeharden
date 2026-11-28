import type {
  CloudBackendId,
  CloudBackendStatus,
  CloudCapabilities,
  CloudSandboxSpec,
  CloudSandboxSummary,
} from "@codeden/contracts";
import type { LinkProcess } from "../../runner/transport-exec";

/**
 * One cloud provider (`docs/codeharden-cloud-sandboxes.md` §3). Everything provider-specific
 * lives behind this; `CloudExecutionBackend` adapts it to upstream's `ExecutionBackend`, and
 * nothing outside `drivers/` knows which provider it is.
 *
 * A driver never logs or returns a credential: names, states and figures only.
 */
export interface CloudSandboxDriver {
  readonly id: CloudBackendId;
  /** What this backend can do; the UI and orchestration read these, never `id`. */
  capabilities(): CloudCapabilities;
  /** Signed in, reachable, plan limits. Never calls a model and never creates a sandbox. */
  test(): Promise<CloudBackendStatus>;
  /** Make the runner image or snapshot for this version and bundle; slow the first time. */
  prepare(onProgress: (line: string) => void): Promise<{ image: string }>;
  /** Make a sandbox (labels, size, region); its processes are started with `start`. */
  create(spec: CloudSandboxSpec): Promise<{ name: string }>;
  /** The sandbox, or null when it no longer exists. */
  get(name: string): Promise<CloudSandboxSummary | null>;
  /** Start a run of a stopped sandbox: its disk comes back, its processes don't. */
  resume(name: string): Promise<void>;
  /** Stop a sandbox, keeping what `stopKeeps` says. */
  stop(name: string): Promise<void>;
  /** Remove a sandbox with its disk and snapshots. One that is already gone is no error. */
  remove(name: string): Promise<void>;
  /** This install's sandboxes, by their labels. */
  list(): Promise<CloudSandboxSummary[]>;
  /** Run a command detached in the sandbox (the runner). */
  start(name: string, cmd: string[], opts?: { cwd?: string }): Promise<{ id: string }>;
  /**
   * Run a command with stdin, stdout and stderr held open: the link (§4). Synchronous like
   * upstream's `ExecLinkConfig.start`: it returns streams at once and connects behind them; a
   * link that can't open ends with `onExit(null)`, and the runner client retries.
   */
  exec(name: string, cmd: string[]): LinkProcess;
  /** The runner's home inside the sandbox. */
  runnerHome(name: string): string;
  /** The runner's own output, when `capabilities().processLogs`. */
  logs?(name: string, commandId: string, signal: AbortSignal): AsyncIterable<string>;
  /** Extend the current run, when `capabilities().extendRun`. */
  extend?(name: string, ms: number): Promise<void>;
}
