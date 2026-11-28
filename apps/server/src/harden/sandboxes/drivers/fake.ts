import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { rm } from "node:fs/promises";
import { join } from "node:path";
import { parseArgs } from "node:util";
import {
  type CloudBackendId,
  type CloudBackendStatus,
  type CloudCapabilities,
  type CloudCredentialField,
  CloudSandboxSpec,
  type CloudSandboxState,
  type CloudSandboxSummary,
  type CloudUsage,
  CODEDEN_VERSION,
  type HardenSandboxSecretKey,
  NO_CLOUD_USAGE,
  RunnerBackendId,
} from "@codeden/contracts";
import { type RunningRunner, startRunner } from "@codeden/runner";
import type { LinkProcess } from "../../../runner/transport-exec";
import { SANDBOX_LABELS, SANDBOX_RUNNER } from "../backend";
import {
  type CloudDriverEnv,
  type CloudRunReport,
  type CloudSandboxDriver,
  NO_DRIVER_ENV,
} from "../driver";
import type { CloudDriverOptions } from "../registry";
import { deadLink, inProcessLink } from "./fake-link";

/**
 * The scripted cloud backend (`docs/codeharden-cloud-sandboxes.md` §3, "The fake driver"):
 * each "sandbox" is a runner started in this process with a home of its own, reached through
 * `codeden runner-link`'s code over in-memory pipes. It needs no account and no network, so
 * every later phase can build and test the cloud path with it. Loaded only when the server has
 * the Fake provider on (`registry.ts`); its capabilities are whatever a test sets.
 */

/** This driver's backend id: only `drivers/` names a backend. */
export const FAKE_SANDBOX_BACKEND: CloudBackendId = "fake-sandbox";

/** What the fake backend can do until a test says otherwise. */
export const DEFAULT_FAKE_CAPABILITIES: CloudCapabilities = {
  stdioLink: true,
  maxRunMs: null,
  extendRun: false,
  stopKeeps: "disk",
  snapshots: false,
  fork: false,
  usage: { activeCpu: "none", memory: "none", network: "none", cost: "none" },
  processLogs: false,
  publicPorts: { max: 0, providerAuth: false },
  networkPolicy: "none",
  credentialInjection: false,
  regions: [{ id: "local", label: "This process" }],
  sizes: [
    { id: "small", vcpus: 2, memoryMb: 4096, label: "2 vCPU, 4 GB" },
    { id: "large", vcpus: 8, memoryMb: 16384, label: "8 vCPU, 16 GB" },
  ],
  arch: process.arch === "arm64" ? "arm64" : "x64",
};

const AVAILABLE: CloudBackendStatus = {
  backend: FAKE_SANDBOX_BACKEND,
  available: true,
  code: "ok",
  version: null,
  reason: null,
  fix: null,
};

/** The fake backend's one credential, a test token: a test decides whether it is needed. */
export const FAKE_SANDBOX_TOKEN: HardenSandboxSecretKey = "harden.fake-sandbox.token";

/** One fake sandbox: its disk is `home`, its one process the runner. */
export interface FakeSandbox {
  name: string;
  /** The folder that stands in for the sandbox's disk; the runner's home. */
  home: string;
  spec: CloudSandboxSpec;
  state: CloudSandboxState;
  runner: RunningRunner | null;
  /** Links open now. */
  links: Set<LinkProcess>;
  createdAt: string;
  runStartedAt: string | null;
  /** How long the current run may last, when the backend has a cap; `extend` raises it. */
  runTimeoutMs: number | null;
  /** Finished runs, oldest first (kept in memory only: a new process starts with none). */
  runs: CloudRunReport[];
}

/** What the scripted provider reports for a finished run of `wallMs`. */
export type FakeRunUsage = (run: { name: string; wallMs: number }) => {
  usage: CloudUsage;
  costUsd: number | null;
};

/** By default the fake provider reports the wall time and nothing else. */
const WALL_ONLY: FakeRunUsage = ({ wallMs }) => ({
  usage: { ...NO_CLOUD_USAGE, wallMs },
  costUsd: null,
});

/**
 * The fake provider's "account": the sandboxes this process knows and their runners, shared by
 * every server in it. What outlives the process is on disk: each sandbox's home and its
 * manifest (`<root>/<name>.json`), from which a driver in the next process finds it again,
 * stopped. Tests script it.
 */
export class FakeSandboxCloud {
  capabilities: CloudCapabilities = DEFAULT_FAKE_CAPABILITIES;
  status: CloudBackendStatus = AVAILABLE;
  /** Thrown by `create` when set. */
  failCreate: Error | null = null;
  /**
   * The test token this "account" accepts; null when it needs none. When set, the backend asks
   * for one (not set up without it), and a check with another value is refused (signed out).
   */
  acceptToken: string | null = null;
  /**
   * What the "Runs on" picker shows an hour costs here; null (the default) for the price
   * table's estimate.
   */
  hourlyUsd: number | null = null;
  /** The provider's clock: when runs start and end. Tests move it. */
  now: () => number = () => Date.now();
  /** What a finished run reports (tests script the usage the ledger books). */
  runUsage: FakeRunUsage = WALL_ONLY;
  readonly sandboxes = new Map<string, FakeSandbox>();
  /** Every driver call, as `<method> <name>`. */
  calls: string[] = [];

  /**
   * The sandbox stops as if its provider stopped it (`reason` `timeout` at a run cap): its
   * links and its runner end, and the run is reported with its usage.
   */
  async halt(name: string, reason = "stopped"): Promise<void> {
    const box = this.sandboxes.get(name);
    if (!box) return;
    for (const link of box.links) link.kill();
    box.links.clear();
    const runner = box.runner;
    box.runner = null;
    if (box.runStartedAt) {
      const endedAt = new Date(this.now()).toISOString();
      const wallMs = Math.max(0, Date.parse(endedAt) - Date.parse(box.runStartedAt));
      const reported = this.runUsage({ name, wallMs });
      box.runs.push({
        startedAt: box.runStartedAt,
        endedAt,
        usage: reported.usage,
        costUsd: reported.costUsd,
        stopReason: reason,
      });
    }
    box.state = "stopped";
    box.runStartedAt = null;
    await runner?.close();
  }

  /**
   * What the end of this process does to the fake provider: every runner and link ends and
   * nothing in memory remains, while the sandboxes' disks (their homes and manifests) stay.
   * The next driver finds them there, stopped, as a provider would after a host restart.
   */
  async loseProcess(): Promise<void> {
    for (const name of [...this.sandboxes.keys()]) await this.halt(name);
    this.sandboxes.clear();
  }

  /** Stop every sandbox's runner and forget them all (tests' cleanup). */
  async reset(): Promise<void> {
    for (const name of [...this.sandboxes.keys()]) await this.halt(name);
    this.sandboxes.clear();
    this.calls = [];
    this.capabilities = DEFAULT_FAKE_CAPABILITIES;
    this.status = AVAILABLE;
    this.failCreate = null;
    this.acceptToken = null;
    this.hourlyUsd = null;
    this.now = () => Date.now();
    this.runUsage = WALL_ONLY;
  }
}

/** The one fake account in this process. */
export const fakeSandboxCloud = new FakeSandboxCloud();

/** The fake driver over `fakeSandboxCloud`; its sandboxes' disks are folders under `root`. */
export class FakeSandboxDriver implements CloudSandboxDriver {
  readonly id = FAKE_SANDBOX_BACKEND;
  readonly label = "Scripted sandboxes";
  readonly description =
    "Development only: each sandbox is a runner in the app's own process, with the Fake provider.";
  /** On by default: it costs nothing and exists only with the Fake provider on. */
  readonly defaultEnabled = true;
  private readonly log?: (message: string) => void;
  private readonly env: CloudDriverEnv;
  private readonly cloud: FakeSandboxCloud;
  /** This install's id: a sandbox labelled with another install's is never listed. */
  private readonly installId: string | null;

  constructor(
    private readonly root: string,
    opts: CloudDriverOptions & { cloud?: FakeSandboxCloud } = {},
  ) {
    this.log = opts.log;
    this.env = opts.env ?? NO_DRIVER_ENV;
    this.cloud = opts.cloud ?? fakeSandboxCloud;
    this.installId = opts.installId ?? null;
  }

  private iso(): string {
    return new Date(this.cloud.now()).toISOString();
  }

  get credentials(): CloudCredentialField[] {
    return [
      {
        key: FAKE_SANDBOX_TOKEN,
        label: "Test token",
        help: "Any value: the scripted backend checks it only when a test asks it to.",
        required: this.cloud.acceptToken !== null,
      },
    ];
  }

  /** The manifest that keeps a sandbox known across a process restart, beside its disk. */
  private manifest(name: string): string {
    return join(this.root, `${name}.json`);
  }

  /**
   * The sandbox, from memory or else from its manifest on disk. One found only on disk is
   * stopped: its runner was a process of a process that has ended.
   */
  private load(name: string): FakeSandbox | undefined {
    const known = this.cloud.sandboxes.get(name);
    if (known) return known;
    let stored: { spec: unknown; createdAt: unknown };
    try {
      stored = JSON.parse(readFileSync(this.manifest(name), "utf8"));
    } catch {
      return undefined;
    }
    const spec = CloudSandboxSpec.safeParse(stored.spec);
    if (!spec.success || typeof stored.createdAt !== "string") return undefined;
    const box: FakeSandbox = {
      name,
      home: join(this.root, name),
      spec: spec.data,
      state: "stopped",
      runner: null,
      links: new Set(),
      createdAt: stored.createdAt,
      runStartedAt: null,
      runTimeoutMs: null,
      runs: [],
    };
    this.cloud.sandboxes.set(name, box);
    return box;
  }

  private find(name: string): FakeSandbox {
    const box = this.load(name);
    if (!box) throw new Error(`No sandbox named ${name}`);
    return box;
  }

  capabilities(): CloudCapabilities {
    return this.cloud.capabilities;
  }

  hourlyEstimateUsd(): number | null {
    return this.cloud.hourlyUsd;
  }

  async test(): Promise<CloudBackendStatus> {
    this.cloud.calls.push("test");
    const wanted = this.cloud.acceptToken;
    if (wanted !== null && (await this.env.secret(FAKE_SANDBOX_TOKEN)) !== wanted) {
      return {
        ...AVAILABLE,
        available: false,
        code: "signed_out",
        reason: "The scripted backend refused the test token",
        fix: "Replace the test token",
      };
    }
    return this.cloud.status;
  }

  async prepare(): Promise<{ image: string }> {
    this.cloud.calls.push("prepare");
    return { image: `fake-runner:${CODEDEN_VERSION}` };
  }

  async create(spec: CloudSandboxSpec): Promise<{ name: string }> {
    const name = `ch-${spec.recordId}`;
    this.cloud.calls.push(`create ${name}`);
    if (this.cloud.failCreate) throw this.cloud.failCreate;
    const home = join(this.root, name);
    mkdirSync(home, { recursive: true });
    const now = this.iso();
    writeFileSync(this.manifest(name), JSON.stringify({ spec, createdAt: now }));
    this.cloud.sandboxes.set(name, {
      name,
      home,
      spec,
      state: "running",
      runner: null,
      links: new Set(),
      createdAt: now,
      runStartedAt: now,
      runTimeoutMs: this.cloud.capabilities.maxRunMs,
      runs: [],
    });
    return { name };
  }

  async get(name: string): Promise<CloudSandboxSummary | null> {
    this.cloud.calls.push(`get ${name}`);
    const box = this.load(name);
    return box ? summary(box) : null;
  }

  async resume(name: string): Promise<void> {
    this.cloud.calls.push(`resume ${name}`);
    const box = this.find(name);
    if (box.state === "running") return;
    box.state = "running";
    box.runStartedAt = this.iso();
    box.runTimeoutMs = this.cloud.capabilities.maxRunMs;
  }

  /** A run's cap grows by `ms`, up to the backend's `maxRunMs`. */
  async extend(name: string, ms: number): Promise<void> {
    this.cloud.calls.push(`extend ${name}`);
    const box = this.find(name);
    const max = this.cloud.capabilities.maxRunMs;
    if (box.state !== "running" || box.runTimeoutMs === null || max === null) return;
    box.runTimeoutMs = Math.min(max, box.runTimeoutMs + ms);
  }

  async runs(name: string): Promise<CloudRunReport[]> {
    return [...(this.load(name)?.runs ?? [])];
  }

  async stop(name: string): Promise<void> {
    this.cloud.calls.push(`stop ${name}`);
    this.find(name);
    await this.cloud.halt(name);
  }

  async remove(name: string): Promise<void> {
    this.cloud.calls.push(`remove ${name}`);
    const box = this.load(name);
    if (!box) return;
    await this.cloud.halt(name);
    this.cloud.sandboxes.delete(name);
    await rm(box.home, { recursive: true, force: true, maxRetries: 3 });
    await rm(this.manifest(name), { force: true });
  }

  async list(): Promise<CloudSandboxSummary[]> {
    const names = existsSync(this.root)
      ? readdirSync(this.root)
          .filter((file) => file.endsWith(".json"))
          .map((file) => file.slice(0, -".json".length))
      : [];
    return names.flatMap((name) => {
      const box = this.load(name);
      const install = box?.spec.labels[SANDBOX_LABELS.install];
      // Another install's sandbox is never this one's to list, stop or delete.
      if (!box || (install !== undefined && install !== this.installId)) return [];
      return [summary(box)];
    });
  }

  /** Runs the runner command `CloudExecutionBackend.runnerCommand` makes; nothing else. */
  async start(name: string, cmd: string[]): Promise<{ id: string }> {
    this.cloud.calls.push(`start ${name}`);
    const box = this.find(name);
    if (box.state !== "running") throw new Error(`The sandbox ${name} isn't running`);
    const [command, ...args] = cmd;
    if (command !== SANDBOX_RUNNER) throw new Error(`The fake sandbox can't run ${command}`);
    const { values } = parseArgs({
      args,
      options: {
        home: { type: "string" },
        backend: { type: "string" },
        fake: { type: "boolean", default: false },
        "no-builtin": { type: "boolean", default: false },
      },
    });
    if (values.home !== box.home) throw new Error(`The runner's home must be ${box.home}`);
    if (!box.runner) {
      box.runner = await startRunner({
        home: box.home,
        backend: RunnerBackendId.parse(values.backend),
        enableFakeProvider: values.fake,
        builtinProviders: !values["no-builtin"],
        log: (message) => this.log?.(`${name}: ${message}`),
      });
    }
    return { id: `runner-${name}` };
  }

  exec(name: string, cmd: string[]): LinkProcess {
    this.cloud.calls.push(`exec ${name}`);
    const box = this.load(name);
    if (box?.state !== "running" || !box.runner) return deadLink();
    const home = cmd[cmd.indexOf("--home") + 1];
    if (cmd[1] !== "runner-link" || home !== box.home) return deadLink();
    const link = inProcessLink(box.home);
    box.links.add(link);
    link.onExit(() => box.links.delete(link));
    return link;
  }

  runnerHome(name: string): string {
    return this.load(name)?.home ?? join(this.root, name);
  }
}

/**
 * A run ends `runTimeoutMs` after it started (the backend's `maxRunMs`, or less until `extend`
 * raises it), when a test gave the backend a cap.
 */
function runEnd(box: FakeSandbox): string | null {
  if (!box.runStartedAt || box.runTimeoutMs === null) return null;
  return new Date(Date.parse(box.runStartedAt) + box.runTimeoutMs).toISOString();
}

function summary(box: FakeSandbox): CloudSandboxSummary {
  return {
    backend: FAKE_SANDBOX_BACKEND,
    name: box.name,
    recordId: box.spec.recordId,
    sessionId: box.spec.sessionId,
    projectId: box.spec.projectId,
    state: box.state,
    region: "local",
    vcpus: box.spec.size.vcpus,
    memoryMb: box.spec.size.memoryMb,
    createdAt: box.createdAt,
    runStartedAt: box.runStartedAt,
    runExpiresAt: box.state === "running" ? runEnd(box) : null,
    usage: NO_CLOUD_USAGE,
    costUsd: null,
    costSource: "estimated",
    version: CODEDEN_VERSION,
  };
}
