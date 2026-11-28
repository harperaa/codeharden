import { mkdirSync } from "node:fs";
import { rm } from "node:fs/promises";
import { join } from "node:path";
import { parseArgs } from "node:util";
import {
  type CloudBackendId,
  type CloudBackendStatus,
  type CloudCapabilities,
  type CloudSandboxSpec,
  type CloudSandboxState,
  type CloudSandboxSummary,
  CODEDEN_VERSION,
  NO_CLOUD_USAGE,
  RunnerBackendId,
} from "@codeden/contracts";
import { type RunningRunner, startRunner } from "@codeden/runner";
import type { LinkProcess } from "../../../runner/transport-exec";
import { SANDBOX_RUNNER } from "../backend";
import type { CloudSandboxDriver } from "../driver";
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
}

/**
 * The fake provider's "account": the sandboxes that exist, shared by every server in this
 * process, so a restarted server finds its sandboxes as it would at a provider. Tests script it.
 */
export class FakeSandboxCloud {
  capabilities: CloudCapabilities = DEFAULT_FAKE_CAPABILITIES;
  status: CloudBackendStatus = AVAILABLE;
  /** Thrown by `create` when set. */
  failCreate: Error | null = null;
  readonly sandboxes = new Map<string, FakeSandbox>();
  /** Every driver call, as `<method> <name>`. */
  calls: string[] = [];

  /** The sandbox stops as if its provider stopped it: its links and its runner end. */
  async halt(name: string): Promise<void> {
    const box = this.sandboxes.get(name);
    if (!box) return;
    for (const link of box.links) link.kill();
    box.links.clear();
    const runner = box.runner;
    box.runner = null;
    box.state = "stopped";
    box.runStartedAt = null;
    await runner?.close();
  }

  /** Stop every sandbox's runner and forget them all (tests' cleanup). */
  async reset(): Promise<void> {
    for (const name of [...this.sandboxes.keys()]) await this.halt(name);
    this.sandboxes.clear();
    this.calls = [];
    this.capabilities = DEFAULT_FAKE_CAPABILITIES;
    this.status = AVAILABLE;
    this.failCreate = null;
  }
}

/** The one fake account in this process. */
export const fakeSandboxCloud = new FakeSandboxCloud();

/** The fake driver over `fakeSandboxCloud`; its sandboxes' disks are folders under `root`. */
export class FakeSandboxDriver implements CloudSandboxDriver {
  readonly id = FAKE_SANDBOX_BACKEND;

  constructor(
    private readonly root: string,
    private readonly log?: (message: string) => void,
    private readonly cloud: FakeSandboxCloud = fakeSandboxCloud,
  ) {}

  private find(name: string): FakeSandbox {
    const box = this.cloud.sandboxes.get(name);
    if (!box) throw new Error(`No sandbox named ${name}`);
    return box;
  }

  capabilities(): CloudCapabilities {
    return this.cloud.capabilities;
  }

  async test(): Promise<CloudBackendStatus> {
    this.cloud.calls.push("test");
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
    const now = new Date().toISOString();
    this.cloud.sandboxes.set(name, {
      name,
      home,
      spec,
      state: "running",
      runner: null,
      links: new Set(),
      createdAt: now,
      runStartedAt: now,
    });
    return { name };
  }

  async get(name: string): Promise<CloudSandboxSummary | null> {
    this.cloud.calls.push(`get ${name}`);
    const box = this.cloud.sandboxes.get(name);
    return box ? summary(box) : null;
  }

  async resume(name: string): Promise<void> {
    this.cloud.calls.push(`resume ${name}`);
    const box = this.find(name);
    if (box.state === "running") return;
    box.state = "running";
    box.runStartedAt = new Date().toISOString();
  }

  async stop(name: string): Promise<void> {
    this.cloud.calls.push(`stop ${name}`);
    this.find(name);
    await this.cloud.halt(name);
  }

  async remove(name: string): Promise<void> {
    this.cloud.calls.push(`remove ${name}`);
    const box = this.cloud.sandboxes.get(name);
    if (!box) return;
    await this.cloud.halt(name);
    this.cloud.sandboxes.delete(name);
    await rm(box.home, { recursive: true, force: true, maxRetries: 3 });
  }

  async list(): Promise<CloudSandboxSummary[]> {
    return [...this.cloud.sandboxes.values()]
      .filter((box) => box.home.startsWith(this.root))
      .map(summary);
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
    const box = this.cloud.sandboxes.get(name);
    if (box?.state !== "running" || !box.runner) return deadLink();
    const home = cmd[cmd.indexOf("--home") + 1];
    if (cmd[1] !== "runner-link" || home !== box.home) return deadLink();
    const link = inProcessLink(box.home);
    box.links.add(link);
    link.onExit(() => box.links.delete(link));
    return link;
  }

  runnerHome(name: string): string {
    return this.cloud.sandboxes.get(name)?.home ?? join(this.root, name);
  }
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
    runExpiresAt: null,
    usage: NO_CLOUD_USAGE,
    costUsd: null,
    costSource: "estimated",
    version: CODEDEN_VERSION,
  };
}
