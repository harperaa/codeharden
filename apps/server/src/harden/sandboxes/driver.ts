import type {
  CloudBackendId,
  CloudBackendStatus,
  CloudCapabilities,
  CloudCredentialField,
  CloudSandboxSpecInit,
  CloudSandboxSummary,
  CloudUsage,
  HardenSandboxSecretKey,
  SandboxSize,
} from "@codeden/contracts";
import type { LinkProcess } from "../../runner/transport-exec";

/**
 * What a driver may read of this server: its own credentials, from the keychain. Only the
 * driver sees a value, only to call its provider; it never logs or returns one.
 */
export interface CloudDriverEnv {
  /** A credential's value, or null when it isn't set. */
  secret(key: HardenSandboxSecretKey): Promise<string | null>;
}

/** One finished run of a sandbox, with what its provider reported for it. */
export interface CloudRunReport {
  startedAt: string;
  endedAt: string;
  /** The run's usage; a figure the provider doesn't report is null. */
  usage: CloudUsage;
  /** Dollars the provider reported for the run; null when it reports none. */
  costUsd: number | null;
  /** Why the run ended: `stopped` (asked to), `timeout` (its run cap), `error`; null unknown. */
  stopReason: string | null;
}

/** A driver's env before it is given one: no credential is set. */
export const NO_DRIVER_ENV: CloudDriverEnv = { secret: async () => null };

/**
 * One cloud provider (`docs/codeharden-cloud-sandboxes.md` §3). Everything provider-specific
 * lives behind this; `CloudExecutionBackend` adapts it to upstream's `ExecutionBackend`, and
 * nothing outside `drivers/` knows which provider it is.
 *
 * A driver never logs or returns a credential: names, states and figures only.
 */
export interface CloudSandboxDriver {
  readonly id: CloudBackendId;
  /** Its name on the Sandboxes page, e.g. "Vercel Sandbox". */
  readonly label: string;
  /** One line about it under the name; null for none. */
  readonly description: string | null;
  /** The credentials it asks for on the Sandboxes page (kept in the keychain). */
  readonly credentials: readonly CloudCredentialField[];
  /** Whether it is on before anyone set it: off for every backend that bills an account. */
  readonly defaultEnabled: boolean;
  /** What this backend can do; the UI and orchestration read these, never `id`. */
  capabilities(): CloudCapabilities;
  /** Signed in, reachable, plan limits. Never calls a model and never creates a sandbox. */
  test(): Promise<CloudBackendStatus>;
  /** Make the runner image or snapshot for this version and bundle; slow the first time. */
  prepare(onProgress: (line: string) => void): Promise<{ image: string }>;
  /** Make a sandbox (labels, size, region); its processes are started with `start`. */
  create(spec: CloudSandboxSpecInit): Promise<{ name: string }>;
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
  /**
   * The sandbox's finished runs, oldest first, with the usage reported for each (the compute
   * ledger books each once). Absent when the provider reports no usage.
   */
  runs?(name: string): Promise<CloudRunReport[]>;
  /**
   * The most an hour in a sandbox of `size` in `region` can cost, in US dollars (every vCPU
   * busy, plus its memory), for the picker and for the spending cap's bound of a run whose
   * usage wasn't read. Never asks the provider. A driver whose regions all have a row in the
   * price table may leave it out; otherwise it is needed: the driver contract test (review
   * fixes 2, F3) asks the backend's bound (`CloudExecutionBackend.hourlyUpperUsd`: the table,
   * else this) for every size in every region the driver offers, and for `null` (the provider's
   * default), and wants a number every time.
   */
  hourlyEstimateUsd?(size: SandboxSize, region: string | null): number | null;
}
