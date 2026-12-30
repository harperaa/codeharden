import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { rm } from "node:fs/promises";
import { join } from "node:path";
import { parseArgs } from "node:util";
import {
  type CloudBackendStatus,
  type CloudCapabilities,
  type CloudCredentialField,
  CloudSandboxSpec,
  type CloudSandboxSpecInit,
  type CloudSandboxSummary,
  CODEDEN_VERSION,
  hardenSandboxPrice,
  hourlyEstimateUsd,
  NO_CLOUD_USAGE,
  RunnerBackendId,
  type SandboxSize,
} from "@codeden/contracts";
import { FakeKeyedProvider } from "@codeden/providers";
import { startRunner } from "@codeden/runner";
import type { LinkProcess } from "../../../runner/transport-exec";
import { SANDBOX_LABELS, SANDBOX_RUNNER } from "../backend";
import {
  type CloudDriverEnv,
  type CloudRunReport,
  type CloudSandboxDriver,
  NO_DRIVER_ENV,
} from "../driver";
import type { CloudDriverOptions } from "../registry";
import {
  FAKE_AVAILABLE as AVAILABLE,
  FAKE_SANDBOX_BACKEND,
  FAKE_SANDBOX_TOKEN,
  type FakeSandbox,
  type FakeSandboxCloud,
  fakeSandboxCloud,
} from "./fake-cloud";
import { deadLink, inProcessLink } from "./fake-link";

/** The sandbox user's home in a fake sandbox's folder (the install-script settings go there). */
export const FAKE_SANDBOX_USER_HOME = "user-home";

/**
 * The scripted cloud backend (`docs/codeharden-cloud-sandboxes.md` §3, "The fake driver"):
 * each "sandbox" is a runner started in this process with a home of its own, reached through
 * `codeden runner-link`'s code over in-memory pipes. It needs no account and no network, so
 * every later phase can build and test the cloud path with it. Loaded only when the server has
 * the Fake provider on (`registry.ts`); its capabilities are whatever a test sets. The scripted
 * "account" it drives is in `fake-cloud.ts`.
 */

export {
  DEFAULT_FAKE_CAPABILITIES,
  FAKE_SANDBOX_BACKEND,
  FAKE_SANDBOX_TOKEN,
  type FakeRunUsage,
  type FakeSandbox,
  FakeSandboxCloud,
  fakeSandboxCloud,
} from "./fake-cloud";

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
        ...(this.cloud.tokenIsScope ? { scope: true } : {}),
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

  /** The scripted figure when a test set one, else the price table's (every region has one). */
  hourlyEstimateUsd(size: SandboxSize, region: string | null): number | null {
    if (this.cloud.hourlyUsd !== null) return this.cloud.hourlyUsd;
    const price = hardenSandboxPrice(FAKE_SANDBOX_BACKEND, region);
    return price ? hourlyEstimateUsd(size, price) : null;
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

  nameFor(recordId: string): string {
    return `ch-${recordId}`;
  }

  async create(init: CloudSandboxSpecInit): Promise<{ name: string }> {
    const spec = CloudSandboxSpec.parse(init);
    const name = this.nameFor(spec.recordId);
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
    // As a provider whose answer was lost after it made the sandbox.
    if (this.cloud.failAfterCreate) throw this.cloud.failAfterCreate;
    return { name };
  }

  async get(name: string): Promise<CloudSandboxSummary | null> {
    this.cloud.calls.push(`get ${name}`);
    await this.cloud.hung("get");
    if (this.cloud.failGet) throw this.cloud.failGet;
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
    await this.cloud.hung("extend");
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
    await this.cloud.hung("stop");
    this.find(name);
    await this.cloud.halt(name);
  }

  async remove(name: string): Promise<void> {
    this.cloud.calls.push(`remove ${name}`);
    if (this.cloud.failRemove) throw this.cloud.failRemove;
    const box = this.load(name);
    if (!box) return;
    await this.cloud.halt(name);
    this.cloud.sandboxes.delete(name);
    await rm(box.home, { recursive: true, force: true, maxRetries: 3 });
    await rm(this.manifest(name), { force: true });
  }

  async list(): Promise<CloudSandboxSummary[]> {
    await this.cloud.hung("list");
    if (this.cloud.failList) throw this.cloud.failList;
    const names = existsSync(this.root)
      ? readdirSync(this.root)
          .filter((file) => file.endsWith(".json"))
          .map((file) => file.slice(0, -".json".length))
      : [];
    return names.flatMap((name) => {
      const box = this.load(name);
      const install = box?.spec.labels[SANDBOX_LABELS.install];
      // Another install's sandbox is never this one's to list, stop or delete. A test can make
      // the driver list them all anyway (`listEveryInstall`): the generic layer must still hold.
      if (!box) return [];
      if (!this.cloud.listEveryInstall && install !== undefined && install !== this.installId) {
        return [];
      }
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
        // The scripted provider that needs a key (C6), and the sandbox user's home, inside the
        // sandbox's own folder: a fake sandbox never writes into the person's home.
        adapters: values.fake ? [new FakeKeyedProvider()] : [],
        hardenUserHome: join(box.home, FAKE_SANDBOX_USER_HOME),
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

  /** The "router" reaches the sandbox's own loopback: it is this machine's (C9). */
  readonly publicListen = "loopback" as const;

  /** Expose `port` as the sandbox's only one; its "public URL" is that port here. */
  async openPort(name: string, port: number): Promise<{ url: string }> {
    this.cloud.calls.push(`openPort ${name} ${port}`);
    const box = this.find(name);
    if (box.state !== "running") throw new Error(`The sandbox ${name} isn't running`);
    this.cloud.ports.set(name, [port]);
    if (this.cloud.failOpenPort) throw this.cloud.failOpenPort;
    return { url: `http://127.0.0.1:${port}` };
  }

  async closePort(name: string, port: number): Promise<void> {
    this.cloud.calls.push(`closePort ${name} ${port}`);
    if (this.cloud.failClosePort) throw this.cloud.failClosePort;
    const left = (this.cloud.ports.get(name) ?? []).filter((p) => p !== port);
    if (left.length > 0) this.cloud.ports.set(name, left);
    else this.cloud.ports.delete(name);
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
    installId: box.spec.labels[SANDBOX_LABELS.install] ?? null,
  };
}
