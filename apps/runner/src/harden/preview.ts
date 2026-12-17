import { realpathSync, statSync } from "node:fs";
import { join } from "node:path";
import {
  type DevPreviewConfig,
  devPreviewSessionKey,
  HARDEN_PREVIEW_LINES_PER_STATUS,
  type HardenGateCloseCommand,
  type HardenGateClosed,
  type HardenGateOpenCommand,
  type HardenGateOpened,
  type HardenGateOriginCommand,
  type HardenGateOriginSet,
  type HardenPreviewRunState,
  type HardenPreviewStartCommand,
  type HardenPreviewStarted,
  type HardenPreviewStatusCommand,
  type HardenPreviewStopCommand,
  type HardenPreviewStopped,
} from "@codeden/contracts";
import {
  isInsidePath,
  isListening,
  PreparedStore,
  Preview,
  type PreviewDeps,
  portIsFree,
  type SpawnPreview,
  spawnPreview,
} from "@codeden/providers";
import type { RunnerCore } from "../commands";
import { CommandError } from "../errors";
import { readLock } from "../lock";
import { TokenGate } from "./gate";
import { closeHardenVerifyJobs } from "./verify";

/**
 * `harden.preview.start/status/stop` (CodeHarden, `docs/dev-preview.md` "In a sandbox"): a
 * session's dev preview, run by the runner in the session's clone inside its sandbox.
 *
 * The commands come from the server, which reads them from the person's confirmed settings
 * (`<home>/dev-preview.json` on the app's computer) and nowhere else; this file never reads one
 * from the workspace, an agent or a tool. It runs them with the dev preview's shared engine
 * (`Preview` in `@codeden/providers`): the same prepare-then-start, the same one restart, and
 * the same process-family rule for ending them. A run the server stops loses its processes at
 * once; one the server stops hearing about (its link gone, the app closed) ends after the lease.
 * Registered by one `case` in `commands.ts`; the runner's close stops them all.
 */

/** Test seams for one runner home: scripted processes, ports and clock. Never set in a product. */
export interface HardenPreviewSeam {
  spawn?: SpawnPreview;
  isListening?: (port: number) => Promise<boolean>;
  portIsFree?: (port: number) => Promise<boolean>;
  now?: () => number;
  /** How long a run lives without a word from the server; null: forever. */
  leaseMs?: number | null;
  stopGraceMs?: number;
  startTimeoutMs?: number;
  prepareTimeoutMs?: number;
}

const SEAMS = new Map<string, HardenPreviewSeam>();

/** Use scripted processes for the runner over `home` (tests); null removes them. */
export function hardenPreviewSeam(home: string, seam: HardenPreviewSeam | null): void {
  if (seam) SEAMS.set(home, seam);
  else SEAMS.delete(home);
}

/** A run that hears nothing from the server for this long ends (its link or the app is gone). */
const LEASE_MS = 2 * 60_000;
const SWEEP_EVERY_MS = 30_000;

interface Entry {
  run: string;
  preview: Preview;
  touched: number;
  /** The ports this run was given: a gate forwards only to one of them. */
  ports: number[];
  /** Its public link's token gate (C9), when one is open; it ends with the run. */
  gate: TokenGate | null;
}

class RunnerPreviews {
  private readonly entries = new Map<string, Entry>();
  private readonly deps: PreviewDeps;
  private readonly seam: HardenPreviewSeam;
  private readonly now: () => number;
  private sweeper: NodeJS.Timeout | null = null;
  private readonly onExit = () => {
    for (const entry of this.entries.values()) entry.preview.killNow();
  };

  constructor(private readonly core: RunnerCore) {
    this.seam = SEAMS.get(core.home) ?? {};
    this.now = this.seam.now ?? Date.now;
    const ownPort = () => readLock(join(core.home, "runner", "runner.json"))?.port;
    this.deps = {
      spawn: this.seam.spawn ?? spawnPreview,
      isListening: this.seam.isListening ?? isListening,
      now: this.now,
      // Nothing outlives the sandbox's run: there is no record to clean up after a crash.
      registry: { add: () => undefined, remove: () => undefined },
      prepared: new PreparedStore(join(core.home, "runner", "harden-preview-prepared.json")),
      stopGraceMs: this.seam.stopGraceMs ?? 5_000,
      startTimeoutMs: this.seam.startTimeoutMs ?? 5 * 60_000,
      prepareTimeoutMs: this.seam.prepareTimeoutMs ?? 15 * 60_000,
      // The runner's own port is never a preview's link, whatever a command prints.
      linkable: (port) => port !== ownPort(),
    };
  }

  async start(cmd: HardenPreviewStartCommand): Promise<HardenPreviewStarted> {
    if (this.core.backend === "local") {
      throw new CommandError(
        "unsupported",
        "Previews of sessions on the app's own computer are run by the app",
      );
    }
    const cwd = this.workspace(cmd.cwd);
    await this.stopSession(cmd.sessionId);
    const ports = await this.ports(cmd);
    const preview = new Preview(
      {
        key: devPreviewSessionKey(cmd.sessionId),
        kind: "session",
        projectId: "sandbox",
        sessionId: cmd.sessionId,
        cwd,
      },
      this.deps,
    );
    const settings: DevPreviewConfig = {
      command: cmd.command,
      prepareCommand: cmd.prepareCommand,
      portVars: cmd.portVars,
      urlFrom: cmd.urlFrom,
      urlPattern: cmd.urlPattern,
      pmEnabled: false,
      confirmedAt: new Date(this.now()).toISOString(),
      baseBranch: null,
    };
    this.entries.set(cmd.sessionId, {
      run: cmd.run,
      preview,
      touched: this.now(),
      ports,
      gate: null,
    });
    this.watch();
    await preview.start(settings, ports);
    return { run: cmd.run, ports };
  }

  async status(cmd: HardenPreviewStatusCommand): Promise<HardenPreviewRunState> {
    const entry = this.entry(cmd.sessionId, cmd.run);
    if (!entry) {
      return {
        run: cmd.run,
        known: false,
        status: null,
        url: null,
        message: null,
        lines: [],
        next: 0,
        partial: null,
        gateIdleMs: null,
      };
    }
    entry.touched = this.now();
    // The server's look is the tick: is something listening yet, or has it taken too long?
    if (entry.preview.active) await entry.preview.poll();
    // A run that ended by itself takes its public link's gate with it (C9).
    if (!entry.preview.active && entry.gate) {
      const gate = entry.gate;
      entry.gate = null;
      await gate.close();
    }
    const { preview } = entry;
    const log = preview.logSince(cmd.since, HARDEN_PREVIEW_LINES_PER_STATUS);
    return {
      run: entry.run,
      known: true,
      status: preview.status === "off" ? "stopped" : preview.status,
      url: preview.url,
      message: preview.message,
      ...log,
      // When the public link's gate last passed a request on: the server's idle clock (I-D).
      gateIdleMs: entry.gate?.idleMs() ?? null,
    };
  }

  async stop(cmd: HardenPreviewStopCommand): Promise<HardenPreviewStopped> {
    if (!this.entry(cmd.sessionId, cmd.run)) return { stopped: false };
    await this.stopSession(cmd.sessionId);
    return { stopped: true };
  }

  /**
   * `harden.gate.open` (C9): a token gate in front of the run's port, for its public link. Only a
   * running run of this session, and only one of the ports it was given; a gate the session
   * already has is closed first, so its cookie stops working.
   */
  async openGate(cmd: HardenGateOpenCommand): Promise<HardenGateOpened> {
    const entry = this.entry(cmd.sessionId, cmd.run);
    if (entry?.preview.status !== "running") {
      throw new CommandError("not_running", "The preview isn't running");
    }
    if (!entry.ports.includes(cmd.port)) {
      throw new CommandError("bad_request", "A gate forwards only to its preview's own port");
    }
    await entry.gate?.close();
    entry.gate = null;
    const gate = await TokenGate.open({ target: cmd.port, digest: cmd.digest, listen: cmd.listen });
    // The run may have ended while the gate opened: it goes with it.
    if (this.entry(cmd.sessionId, cmd.run) !== entry) {
      await gate.close();
      throw new CommandError("not_running", "The preview isn't running");
    }
    entry.gate = gate;
    return { run: entry.run, port: gate.port };
  }

  /**
   * `harden.gate.origin`: the origin the provider gave the gate's port. Until it is set the gate
   * trades no token; afterwards it refuses another site's `Origin` where one counts.
   */
  originGate(cmd: HardenGateOriginCommand): HardenGateOriginSet {
    const gate = this.entry(cmd.sessionId, cmd.run)?.gate;
    if (!gate) return { set: false };
    gate.setOrigin(cmd.origin);
    return { set: true };
  }

  /** `harden.gate.close`: the session's gate closes (its link is revoked). */
  async closeGate(cmd: HardenGateCloseCommand): Promise<HardenGateClosed> {
    const entry = this.entries.get(cmd.sessionId);
    const gate = entry?.gate;
    if (!entry || !gate) return { closed: false };
    entry.gate = null;
    await gate.close();
    return { closed: true };
  }

  /** Every run ends: the runner is closing. */
  async closeAll(): Promise<void> {
    const all = [...this.entries.values()];
    this.entries.clear();
    this.unwatch();
    await Promise.all(all.map((entry) => entry.gate?.close()));
    await Promise.all(all.map((entry) => entry.preview.stop("off").catch(() => undefined)));
  }

  /** End the runs the server stopped asking about (tests call it in place of the timer). */
  async sweep(): Promise<void> {
    const lease = this.seam.leaseMs === undefined ? LEASE_MS : this.seam.leaseMs;
    if (lease === null) return;
    const now = this.now();
    for (const [sessionId, entry] of [...this.entries]) {
      if (now - entry.touched >= lease) await this.stopSession(sessionId);
    }
  }

  private entry(sessionId: string, run: string): Entry | undefined {
    const entry = this.entries.get(sessionId);
    return entry?.run === run ? entry : undefined;
  }

  private async stopSession(sessionId: string): Promise<void> {
    const entry = this.entries.get(sessionId);
    if (!entry) return;
    this.entries.delete(sessionId);
    if (this.entries.size === 0) this.unwatch();
    // A stopped preview's public link stops working with it (C9).
    await entry.gate?.close();
    await entry.preview.stop("off");
  }

  /** The session's clone: a folder inside this runner's home, as its workspaces all are. */
  private workspace(requested: string): string {
    let real: string;
    let home: string;
    try {
      real = realpathSync(requested);
      home = realpathSync(this.core.home);
    } catch {
      throw new CommandError("cwd_missing", "The session's workspace isn't there");
    }
    if (!isInsidePath(home, real) || real === home || !statSync(real).isDirectory()) {
      throw new CommandError("bad_request", "A preview runs only in a session's own workspace");
    }
    return real;
  }

  /** Free ports from the range, none of them asked to be avoided, nor the runner's own. */
  private async ports(cmd: HardenPreviewStartCommand): Promise<number[]> {
    const isFree = this.seam.portIsFree ?? portIsFree;
    const avoid = new Set(cmd.avoid);
    const own = readLock(join(this.core.home, "runner", "runner.json"))?.port;
    if (own) avoid.add(own);
    const from = Math.min(cmd.portRange.from, cmd.portRange.to);
    const to = Math.max(cmd.portRange.from, cmd.portRange.to);
    const found: number[] = [];
    for (let port = from; port <= to && found.length < cmd.portCount; port++) {
      if (!avoid.has(port) && (await isFree(port))) found.push(port);
    }
    if (found.length < cmd.portCount) {
      throw new CommandError("no_ports", `No free port between ${from} and ${to} in the sandbox`);
    }
    return found;
  }

  private watch(): void {
    if (this.sweeper) return;
    process.on("exit", this.onExit);
    this.sweeper = setInterval(() => void this.sweep(), SWEEP_EVERY_MS);
    this.sweeper.unref?.();
  }

  private unwatch(): void {
    if (!this.sweeper) return;
    clearInterval(this.sweeper);
    this.sweeper = null;
    process.off("exit", this.onExit);
  }
}

const HOSTS = new WeakMap<RunnerCore, RunnerPreviews>();
/** The open runners' previews by home, for the tests' `sweepHardenPreviews`. */
const BY_HOME = new Map<string, RunnerPreviews>();

function previewsOf(core: RunnerCore): RunnerPreviews {
  let host = HOSTS.get(core);
  if (!host) {
    host = new RunnerPreviews(core);
    HOSTS.set(core, host);
    BY_HOME.set(core.home, host);
  }
  return host;
}

type PreviewCommand =
  | HardenPreviewStartCommand
  | HardenPreviewStatusCommand
  | HardenPreviewStopCommand
  | HardenGateOpenCommand
  | HardenGateCloseCommand
  | HardenGateOriginCommand;

/** One `harden.preview.*` or `harden.gate.*` command from the server (`commands.ts`). */
export function executeHardenPreview(
  core: RunnerCore,
  command: PreviewCommand,
): Promise<
  | HardenPreviewStarted
  | HardenPreviewRunState
  | HardenPreviewStopped
  | HardenGateOpened
  | HardenGateClosed
  | HardenGateOriginSet
> {
  const host = previewsOf(core);
  switch (command.name) {
    case "harden.preview.start":
      return host.start(command);
    case "harden.preview.status":
      return host.status(command);
    case "harden.preview.stop":
      return host.stop(command);
    case "harden.gate.open":
      if (core.backend === "local") {
        return Promise.reject(
          new CommandError("unsupported", "Public links are for previews in a sandbox"),
        );
      }
      return host.openGate(command);
    case "harden.gate.close":
      return host.closeGate(command);
    case "harden.gate.origin":
      return Promise.resolve(host.originGate(command));
  }
}

/** The runner closes: every preview it runs ends (`runner.ts`), and every local test job. */
export async function closeHardenPreviews(core: RunnerCore): Promise<void> {
  await closeHardenVerifyJobs(core);
  const host = HOSTS.get(core);
  if (!host) return;
  if (BY_HOME.get(core.home) === host) BY_HOME.delete(core.home);
  await host.closeAll();
}

/** End the runs over `home` whose lease ran out, as the runner's timer does (tests). */
export async function sweepHardenPreviews(home: string): Promise<void> {
  await BY_HOME.get(home)?.sweep();
}
