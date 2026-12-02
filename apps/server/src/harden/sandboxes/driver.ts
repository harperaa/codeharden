import type {
  CloudAccountPlan,
  CloudBackendId,
  CloudBackendStatus,
  CloudCapabilities,
  CloudCredentialField,
  CloudNetworkPolicy,
  CloudSandboxSpecInit,
  CloudSandboxSummary,
  CloudSetupGuide,
  CloudUsage,
  HardenGateListen,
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

/**
 * A header rule at the provider's proxy (`docs/codeharden-cloud-sandboxes.md` §9.2, §9.5, phase
 * C8): on a request to `host` whose header `header` equals `equals` exactly (a placeholder the
 * sandbox holds), the proxy sets the headers of `set` before the request leaves. The values of
 * `set` are secrets (a token, a key): a driver passes them only to its provider and scrubs them
 * from every message.
 */
export interface CloudProxyRule {
  /** An exact host name; a rule for a host the policy doesn't allow is never applied. */
  host: string;
  /** The request header to match, by name (any case). */
  header: string;
  /** Its exact value. */
  equals: string;
  /** An RE2 pattern the request's path (without its query) must match; any path when absent. */
  path?: string;
  /** The methods it applies to; all when absent. */
  methods?: string[];
  set: Record<string, string>;
}

/** A sandbox's whole outbound policy: its allow-list and the header rules laid over it. */
export interface CloudProxyPolicy {
  network: CloudNetworkPolicy;
  rules: CloudProxyRule[];
}

/** A request a driver makes from inside a running sandbox, to see what its proxy does. */
export interface CloudProbe {
  url: string;
  headers: Record<string, string>;
}

/**
 * A snapshot the provider stores for this install, which it bills by size and time (review of
 * C7, I3): a stopped sandbox's disk, or a region's runner image.
 */
export interface CloudStoredSnapshot {
  /** The provider's id of the snapshot. */
  id: string;
  /** The sandbox whose disk it keeps; null for a runner image. */
  sandbox: string | null;
  region: string | null;
  /** Its size as the provider reports it; null when it didn't say. */
  bytes: number | null;
  /** The most it can be (the sandbox's disk), booked when `bytes` is null: never zero. */
  boundBytes: number;
  /** When it was made (ms). */
  createdAt: number;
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
  /** How a person sets it up, shown on the Sandboxes page; absent for none. */
  readonly setupGuide?: CloudSetupGuide;
  /** Whether it is on before anyone set it: off for every backend that bills an account. */
  readonly defaultEnabled: boolean;
  /** What this backend can do; the UI and orchestration read these, never `id`. */
  capabilities(): CloudCapabilities;
  /** Signed in, reachable, plan limits. Never calls a model and never creates a sandbox. */
  test(): Promise<CloudBackendStatus>;
  /**
   * Make the runner image or snapshot for this version and bundle; slow the first time.
   * `beforeRemove` is awaited with a builder sandbox's name just before the driver removes it,
   * so its run is booked like any other (review of C7, M5).
   */
  prepare(
    onProgress: (line: string) => void,
    hooks?: { beforeRemove?: (name: string) => Promise<void> },
  ): Promise<{ image: string }>;
  /**
   * Why this build can't prepare at all (a driver whose image is made from the runner bundle,
   * in a build without one), safe to show; null when it can. Read without calling the provider.
   */
  prepareBlocked?(): string | null;
  /** Make a sandbox (labels, size, region); its processes are started with `start`. */
  create(spec: CloudSandboxSpecInit): Promise<{ name: string }>;
  /**
   * The name `create` gives the sandbox of a record, known before it is asked, so a create that
   * fails or outlives its deadline can be found and removed (review of C7, I2).
   */
  nameFor?(recordId: string): string;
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
  /**
   * What data transfer costs this account per GB in `region`, when it differs by plan (Vercel:
   * included on Hobby and Pro, charged on Enterprise; review of C7, M6); null: the price
   * table's. A plan it can't tell is priced at the charged rate, never at zero.
   */
  transferGbUsd?(region: string | null): number | null;
  /**
   * The account's plan, where it changes what is counted or allowed: read at the last check,
   * stated by a person, or neither (`CloudAccountPlan`). Absent: the plan doesn't matter here.
   */
  plan?(): CloudAccountPlan;
  /**
   * The snapshots it stores for this install's sandboxes (`sandboxes`, their names) and runner
   * images, with their sizes: snapshot storage is billed (review of C7, I3).
   */
  storage?(sandboxes: string[]): Promise<CloudStoredSnapshot[]>;
  /**
   * Replace the sandbox's whole outbound policy (capabilities `allow-list-live` or
   * `credentialInjection`). `save`: also its saved configuration, which its next runs start
   * with (a stopped sandbox only gets that); otherwise the running run only, so nothing of it
   * outlives the run. Rules for a host the allow-list doesn't allow are left out, never allowed.
   */
  setPolicy?(name: string, policy: CloudProxyPolicy, opts: { save: boolean }): Promise<void>;
  /**
   * Make `request` from inside the running sandbox (a command the driver starts, not the
   * runner) and return the HTTP status it got; null when it got none (refused, a TLS error).
   */
  probe?(name: string, request: CloudProbe): Promise<number | null>;
  /** The runner's own output from its start, then live until `signal` ends it (`processLogs`). */
  runnerLog?(name: string, signal: AbortSignal): AsyncIterable<string>;
  /**
   * Public ports (capability `publicPorts.max > 0`, phase C9): where a token gate in the sandbox
   * must listen for the provider's router to reach it. A driver with `openPort` sets it.
   */
  readonly publicListen?: HardenGateListen;
  /**
   * Expose `port` of the running sandbox at a public URL (its origin, no path), as the only port
   * the server has opened there: the gate's, never a dev server's. Never resumes a sandbox.
   */
  openPort?(name: string, port: number): Promise<{ url: string }>;
  /**
   * Stop exposing `port`, in the running sandbox and in what its next runs start with. Resolves
   * only once the provider confirms it (a running sandbox lists no route for it); anything else
   * throws, and the caller fails closed. A sandbox that is gone is no error.
   */
  closePort?(name: string, port: number): Promise<void>;
}
