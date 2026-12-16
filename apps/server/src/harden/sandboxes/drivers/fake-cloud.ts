import {
  type CloudBackendId,
  type CloudBackendStatus,
  type CloudCapabilities,
  type CloudSandboxSpec,
  type CloudSandboxState,
  type CloudUsage,
  type HardenSandboxSecretKey,
  NO_CLOUD_USAGE,
} from "@codeden/contracts";
import type { RunningRunner } from "@codeden/runner";
import type { LinkProcess } from "../../../runner/transport-exec";
import type { CloudRunReport } from "../driver";

/**
 * The scripted provider's "account" behind the fake driver (`fake.ts`): its capabilities, its
 * status, its clock and the sandboxes it holds, all of which tests script. Loaded only with the
 * fake driver, so only with the Fake provider on.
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

export const FAKE_AVAILABLE: CloudBackendStatus = {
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
  status: CloudBackendStatus = FAKE_AVAILABLE;
  /** Thrown by `create` when set. */
  failCreate: Error | null = null;
  /**
   * The test token this "account" accepts; null when it needs none. When set, the backend asks
   * for one (not set up without it), and a check with another value is refused (signed out).
   */
  acceptToken: string | null = null;
  /** The test token says where sandboxes are made (`scope`), as a provider's project id does. */
  tokenIsScope = false;
  /** `list` throws, as a provider that can't be reached does. */
  failList: Error | null = null;
  /**
   * What the "Runs on" picker shows an hour costs here; null (the default) for the price
   * table's estimate.
   */
  hourlyUsd: number | null = null;
  /** The provider's clock: when runs start and end. Tests move it. */
  now: () => number = () => Date.now();
  /** What a finished run reports (tests script the usage the ledger books). */
  runUsage: FakeRunUsage = WALL_ONLY;
  /** `list` returns every sandbox, other installs' too, as a careless driver might. */
  listEveryInstall = false;
  /** `get` throws, as a provider that can't be reached does. */
  failGet: Error | null = null;
  /** `create` makes the sandbox, then throws (its answer was lost). */
  failAfterCreate: Error | null = null;
  /** `remove` throws and keeps the sandbox. */
  failRemove: Error | null = null;
  /**
   * Calls that never answer, as over a half-open connection: each entry (`list`, `get`, `stop`,
   * `extend`) makes the next call of that method hang for good, once.
   */
  hangs: string[] = [];

  /** Never settles when the next `method` call is to hang (`hangs`); at once otherwise. */
  hung(method: string): Promise<void> {
    const at = this.hangs.indexOf(method);
    if (at < 0) return Promise.resolve();
    this.hangs.splice(at, 1);
    return new Promise(() => undefined);
  }
  readonly sandboxes = new Map<string, FakeSandbox>();
  /**
   * Each sandbox's exposed ports (C9): saved with the sandbox, so a stop keeps them, as a
   * provider's saved configuration would. Its "public URL" is the port on this machine's loopback.
   */
  readonly ports = new Map<string, number[]>();
  /**
   * Let the scripted backend open public ports, for a local trial of public preview links (off
   * by default: development and tests keep "can't open a public port" unless they ask). A link's
   * "public URL" is then the gate's port on this machine's loopback (`openPort`), in front of the
   * real token gate its runner opens. A person still allows links per backend on this computer.
   */
  allowPublicPorts(max = 1): void {
    this.capabilities = { ...this.capabilities, publicPorts: { max, providerAuth: false } };
  }
  /** Thrown by `openPort` when set (after it exposed the port: its answer was lost). */
  failOpenPort: Error | null = null;
  /** Thrown by `closePort` when set; the port stays exposed. */
  failClosePort: Error | null = null;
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
    this.hangs = [];
    this.failAfterCreate = null;
    this.failRemove = null;
    this.capabilities = DEFAULT_FAKE_CAPABILITIES;
    this.status = FAKE_AVAILABLE;
    this.failCreate = null;
    this.acceptToken = null;
    this.tokenIsScope = false;
    this.failList = null;
    this.hourlyUsd = null;
    this.now = () => Date.now();
    this.runUsage = WALL_ONLY;
    this.listEveryInstall = false;
    this.failGet = null;
    this.ports.clear();
    this.failOpenPort = null;
    this.failClosePort = null;
  }
}

/** The one fake account in this process. */
export const fakeSandboxCloud = new FakeSandboxCloud();
