/**
 * What the Vercel driver uses of `@vercel/sandbox` (`docs/codeharden-cloud-sandboxes.md` §4, §5),
 * as a port: the real SDK behind it in the app (`sdk.ts`), a scripted client in tests. Shapes are
 * the SDK 5.0.0 type definitions', cut to what the driver reads. Nothing here holds a credential:
 * the client is made with one and never hands it back.
 */

/** A sandbox's status as the API reports it. */
export type VercelStatus =
  | "pending"
  | "running"
  | "stopping"
  | "stopped"
  | "failed"
  | "aborted"
  | "snapshotting";

/** One line of a command's output (`Command.logs()`). */
export interface VercelLogLine {
  stream: "stdout" | "stderr";
  data: string;
}

/** A command started in a sandbox (`Command`). */
export interface VercelCommand {
  readonly cmdId: string;
  /**
   * Its exit code when the API reported it finished as this handle was read (`getCommand` of a
   * command that has exited), else null: still running, or not known yet.
   */
  readonly exitCode: number | null;
  /**
   * Write bytes to its stdin (the SDK takes a `Uint8Array` as it is; a string it would encode, so
   * a batch is never cut as text inside a UTF-8 character): delivered in call order, resolving
   * once the process accepted it. The
   * SDK sends the byte offset with each request, so it resends safely across a dropped
   * connection and retries a rate-limited one; after a failure every later write is refused.
   */
  writeStdin(data: Uint8Array): Promise<void>;
  closeStdin(): Promise<void>;
  kill(signal?: "SIGTERM" | "SIGKILL"): Promise<void>;
  /** Its output from the start, then live until it ends or `signal` aborts. */
  logs(signal: AbortSignal): AsyncIterable<VercelLogLine>;
  wait(signal?: AbortSignal): Promise<{ exitCode: number }>;
}

/** A command to run, always detached (`runCommand({ detached: true })`); never with `env`. */
export interface VercelRunParams {
  cmd: string;
  args: string[];
  cwd?: string;
  sudo?: boolean;
  /** Keep stdin open for `writeStdin` (the link). */
  stdin?: boolean;
}

/** One run (a "session" in Vercel's words) of a sandbox, with the usage reported for it. */
export interface VercelRun {
  id: string;
  status: VercelStatus;
  region: string | null;
  vcpus: number | null;
  memoryMb: number | null;
  startedAt: number | null;
  stoppedAt: number | null;
  /** Wall time, in ms. */
  durationMs: number | null;
  /** "only reported once the VM is stopped". */
  activeCpuMs: number | null;
  ingressBytes: number | null;
  egressBytes: number | null;
  stopReason: string | null;
}

/** What `list` and `get` report about a sandbox (`Sandbox` getters, list items). */
export interface VercelSandboxInfo {
  name: string;
  status: VercelStatus;
  region: string | null;
  vcpus: number | null;
  memoryMb: number | null;
  createdAt: number;
  /** When the current run started; null when the API doesn't say. */
  statusUpdatedAt: number | null;
  /** When the current run will be stopped (its timeout). */
  expiresAt: number | null;
  tags: Record<string, string>;
  totalActiveCpuMs: number | null;
  totalDurationMs: number | null;
  totalIngressBytes: number | null;
  totalEgressBytes: number | null;
}

/** A handle on one sandbox. Its methods never resume a stopped sandbox unless they say so. */
export interface VercelSandbox extends VercelSandboxInfo {
  /** Start a detached command; the sandbox must be running (the driver checks first). */
  runCommand(params: VercelRunParams): Promise<VercelCommand>;
  /** A command started earlier, by its id. */
  getCommand(cmdId: string): Promise<VercelCommand>;
  writeFiles(files: { path: string; content: Uint8Array; mode?: number }[]): Promise<void>;
  /** Stop the run; a persistent sandbox's disk is snapshotted ("does not auto-resume"). */
  stop(): Promise<void>;
  /**
   * Delete it; with `snapshots`, its snapshots no other sandbox uses too. The runner snapshot's
   * builder is deleted without them, or the snapshot just made would go with it.
   */
  delete(opts: { snapshots: boolean }): Promise<void>;
  extendTimeout(ms: number): Promise<void>;
  /** Snapshot its disk (this stops it); `expirationMs` from the snapshot's last use. */
  snapshot(expirationMs: number): Promise<{ snapshotId: string; sizeBytes: number | null }>;
  /** Its runs, oldest first. */
  runs(): Promise<VercelRun[]>;
  /**
   * Replace its whole network policy. `save`: `Sandbox.update({ networkPolicy })`, applied to the
   * running session (if any) and then saved as the sandbox's configuration (not atomic: the
   * session may keep it when saving fails). Otherwise `Session.update`, the running session only
   * (its next run starts from the saved one). Neither resumes a stopped sandbox.
   */
  updatePolicy(policy: VercelPolicy, opts: { save: boolean }): Promise<void>;
  /**
   * Replace the exposed ports (C9; `Sandbox.update({ ports })`): "the full desired port list:
   * any currently exposed port omitted from the array will be deregistered", saved with the
   * sandbox and applied to the running session's routes. It doesn't touch the network policy and
   * doesn't resume a stopped sandbox. Returns the routes the API answered with.
   */
  setPorts(ports: number[]): Promise<VercelRoute[]>;
  /** The running session's routes as read with this handle; empty when it has no session. */
  readonly routes: VercelRoute[];
}

/** A port's public address (`SandboxRouteData`: `url`, `subdomain`, `port`). */
export interface VercelRoute {
  port: number;
  url: string;
}

/** A matcher on one value (`NetworkPolicyMatcher`), as the driver uses it. */
export type VercelMatcher = { exact: string } | { regex: string };

/**
 * One rule for a domain (`NetworkPolicyRule` with `transform`): on a request matching `match`,
 * the proxy sets `transform[].headers` ("credentials brokering": the values never enter the
 * sandbox). The values are secrets.
 */
export interface VercelRule {
  match: {
    path?: VercelMatcher;
    method?: string[];
    headers: { key: VercelMatcher; value: VercelMatcher }[];
  };
  transform: { headers: Record<string, string> }[];
}

/**
 * The network policy as the SDK takes it: allow all, none, exactly these hosts, or the record
 * form, each allowed host with its rules (`"*"` with none: every other host too).
 */
export type VercelPolicy =
  | "allow-all"
  | "deny-all"
  | { allow: string[] }
  | { allow: Record<string, VercelRule[]> };

/** How a sandbox is made (`Sandbox.create`). Never with `env` or a `git` source. */
export interface VercelCreateParams {
  name: string;
  source: { type: "snapshot"; snapshotId: string } | { type: "image"; image: string };
  vcpus: number;
  region: string | null;
  /** The first run's timeout, in ms. */
  timeoutMs: number;
  networkPolicy: VercelPolicy;
  /** At most 5 (the API's limit). */
  tags: Record<string, string>;
  persistent: boolean;
  /** How long its snapshots last after their last use, in ms. */
  snapshotExpirationMs?: number;
  /** Keep only this many snapshots of it, deleting the rest. */
  keepLastSnapshots?: number;
}

/** A snapshot, as `Snapshot.get` reports it. */
export interface VercelSnapshotInfo {
  id: string;
  status: "created" | "failed" | "deleted";
  sizeBytes: number | null;
  expiresAt: number | null;
  region: string | null;
  /** When it was made (ms); null when not reported. */
  createdAt?: number | null;
}

/** The team's plan, read from the REST API (`GET /v2/teams/:id`, `billing.plan`). */
export type VercelPlan = "hobby" | "pro" | "enterprise" | null;

/** A client made with one credential: the driver's only way to Vercel. */
export interface VercelClient {
  create(params: VercelCreateParams): Promise<VercelSandbox>;
  /** The sandbox, or null when there is none; never resumes it. */
  get(name: string): Promise<VercelSandbox | null>;
  /** Start a new run of a stopped sandbox (`Sandbox.get({ resume: true })`). */
  resume(name: string): Promise<VercelSandbox>;
  /** Every sandbox of the project carrying this tag (one tag filter, as the API allows). */
  list(tag: { key: string; value: string }): Promise<VercelSandboxInfo[]>;
  snapshot(id: string): Promise<VercelSnapshotInfo | null>;
  /** The snapshots of one sandbox (`Snapshot.list({ name })`), for the storage they bill. */
  snapshots(sandbox: string): Promise<VercelSnapshotInfo[]>;
  deleteSnapshot(id: string): Promise<void>;
  /** The team's plan; null when the token may not read it (a project-scoped token). */
  plan(): Promise<VercelPlan>;
}

/** What makes a client: the credential, read from the keychain for each use. */
export interface VercelCredential {
  token: string;
  teamId: string;
  projectId: string;
}

export type VercelClientFactory = (credential: VercelCredential) => Promise<VercelClient>;

/** An API error with its HTTP status (the SDK's `APIError.response.status`). */
export function httpStatusOf(error: unknown): number | null {
  if (!error || typeof error !== "object") return null;
  const response = (error as { response?: { status?: unknown } }).response;
  if (response && typeof response.status === "number") return response.status;
  const status = (error as { status?: unknown }).status;
  return typeof status === "number" ? status : null;
}
