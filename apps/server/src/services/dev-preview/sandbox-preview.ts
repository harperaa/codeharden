import { randomBytes } from "node:crypto";
import {
  DEV_PREVIEW_LOG_LINES,
  DEV_PREVIEW_TAIL_LINES,
  type DevPreviewConfig,
  type DevPreviewLimits,
  type DevPreviewSandbox,
  type DevPreviewStatus,
  devPreviewPortCount,
  HardenPreviewRunState,
  HardenPreviewStarted,
  localPreviewUrl,
  stripTerminalCodes,
} from "@codeden/contracts";
import type { PreviewTarget } from "@codeden/providers";
import { errorMessage } from "../errors";
import type { RunnerPort } from "../runner-port";
import type { PreviewHandle } from "./preview";

/** What a sandbox's preview needs from the service; replaced in tests. */
export interface SandboxPreviewDeps {
  /** The runner the session is routed to now (its `runnerId`), looked up at every call. */
  runner: () => RunnerPort;
  limits: () => DevPreviewLimits;
  /** Ports no preview is given: the app's own and upstream's, kept out in a sandbox too. */
  reserved: () => ReadonlySet<number>;
  now: () => number;
  /** How long the runner may stay unreachable before the preview counts as ended. */
  unreachableMs: number;
  /** The shortest time between two looks at the runner. */
  pollEveryMs: number;
  log?: (message: string) => void;
  /** It stopped running (stopped, failed, gone with its sandbox): its public link goes (C9). */
  ended?: () => void;
}

const ACTIVE: ReadonlySet<DevPreviewStatus> = new Set(["preparing", "starting", "running"]);
const START_TIMEOUT_MS = 30_000;
/** A look at a run asks its runner for at most this long (it is asked again at the next tick). */
const STATUS_TIMEOUT_MS = 5_000;
const STOP_TIMEOUT_MS = 10_000;

/** A runner's words, as one line of plain text of a bounded length. */
function clean(text: string | null, max = 500): string | null {
  if (!text) return null;
  const line = stripTerminalCodes(text).replace(/\s+/g, " ").trim();
  return line ? line.slice(0, max) : null;
}

/**
 * A session's preview in its sandbox (`docs/dev-preview.md`, "In a sandbox"): the server's
 * mirror of what the session's runner runs there (`harden.preview.*`, the runner's
 * `harden/preview.ts`). It is started only by the service's starter, with the settings it read
 * from the store; it sends them to the session's own runner, which runs them in the session's
 * clone with the shared engine.
 *
 * The runner is untrusted. Each start has a random run id, and only an answer about that run
 * from the runner the session is routed to is used; anything else is ignored. The link is built
 * here from a loopback address with a port the run was given, so it always names the sandbox's
 * own `localhost`, and it is only ever opened in the session's browser panel, which runs in the
 * sandbox too. The runner's messages and log lines are shown as plain text, like any output.
 */
export class SandboxPreview implements PreviewHandle {
  readonly where = "sandbox" as const;
  status: DevPreviewStatus = "off";
  url: string | null = null;
  ports: number[] = [];
  message: string | null = null;
  startedAt: number | null = null;
  claimed = 0;
  /**
   * When its public link's gate last passed a request on, by this server's clock, from the
   * runner's last answer (the runner's claim; `SandboxPreviews.inUse` decides what it counts for).
   */
  gateUsedAt: number | null = null;

  private settings: DevPreviewConfig | null = null;
  /** The run the runner knows this start by; null when nothing runs there for it. */
  private run: string | null = null;
  /** Bumped by every start and stop; an answer to an older one is dropped. */
  private epoch = 0;
  private everRan = false;
  private readonly lines: string[] = [];
  private partial = "";
  private next = 0;
  private looking: Promise<void> | null = null;
  /** The epoch of the start whose request is still on its way to the runner. */
  private launching: number | null = null;
  private lastLook = 0;
  private unreachableSince: number | null = null;
  private readonly stopping = new Set<Promise<void>>();

  constructor(
    readonly target: PreviewTarget,
    /** Where it runs, as the strip and the Dev Servers page say it. */
    readonly sandbox: DevPreviewSandbox,
    private readonly deps: SandboxPreviewDeps,
  ) {}

  get confirmedAt(): string | null {
    return this.settings?.confirmedAt ?? null;
  }

  get active(): boolean {
    return ACTIVE.has(this.status);
  }

  /** The run the runner knows this start by, while one runs there (a public link's gate is tied to it). */
  get runId(): string | null {
    return this.run;
  }

  /** Whatever ended the run, the public link goes with it. */
  private gone(): void {
    this.deps.ended?.();
  }

  get stopsPending(): boolean {
    return this.stopping.size > 0;
  }

  log(): string[] {
    return this.partial ? [...this.lines, this.partial] : [...this.lines];
  }

  tail(): string[] {
    return this.log().slice(-DEV_PREVIEW_TAIL_LINES);
  }

  /** Start with confirmed settings; the runner picks the ports in the sandbox. */
  async start(settings: DevPreviewConfig, _ports: number[]): Promise<void> {
    const epoch = ++this.epoch;
    // A new run: a link to the old one goes.
    if (this.run) this.gone();
    const run = randomBytes(16).toString("hex");
    this.settings = settings;
    this.run = run;
    this.status = settings.prepareCommand ? "preparing" : "starting";
    this.message = null;
    this.url = null;
    this.ports = [];
    this.everRan = false;
    this.lines.length = 0;
    this.partial = "";
    this.next = 0;
    this.unreachableSince = null;
    this.gateUsedAt = null;
    this.startedAt = this.deps.now();
    const limits = this.deps.limits();
    const reserved = [...this.deps.reserved()].filter((p) => p >= 1024 && p <= 65535);
    let reply: unknown;
    // Until the runner has the run, a look would find none and end it.
    this.launching = epoch;
    try {
      reply = await this.deps.runner().request(
        {
          name: "harden.preview.start",
          sessionId: this.target.sessionId ?? "",
          run,
          cwd: this.target.cwd,
          command: settings.command,
          prepareCommand: settings.prepareCommand,
          portVars: settings.portVars,
          portCount: devPreviewPortCount(settings),
          portRange: { from: limits.portFrom, to: limits.portTo },
          avoid: reserved.slice(0, 64),
          urlFrom: settings.urlFrom,
          urlPattern: settings.urlPattern,
        },
        START_TIMEOUT_MS,
      );
    } catch (error) {
      if (epoch !== this.epoch) return;
      this.fail(`The sandbox's runner couldn't start it: ${clean(errorMessage(error))}`);
      return;
    } finally {
      if (this.launching === epoch) this.launching = null;
    }
    if (epoch !== this.epoch) {
      // Stopped while the start was on its way: the run the runner just began ends at once.
      const stopping = this.sendStop(run).finally(() => this.stopping.delete(stopping));
      this.stopping.add(stopping);
      return;
    }
    const started = HardenPreviewStarted.safeParse(reply);
    const count = devPreviewPortCount(settings);
    const from = Math.min(limits.portFrom, limits.portTo);
    const to = Math.max(limits.portFrom, limits.portTo);
    const ports = started.success ? started.data.ports : [];
    if (
      !started.success ||
      started.data.run !== run ||
      ports.length !== count ||
      new Set(ports).size !== ports.length ||
      ports.some((p) => p < from || p > to || reserved.includes(p))
    ) {
      this.fail("The sandbox's runner answered the start with something the app can't use.");
      // Whatever it began for this run is not used: it ends.
      const stopping = this.sendStop(run).finally(() => this.stopping.delete(stopping));
      this.stopping.add(stopping);
      return;
    }
    this.ports = ports;
  }

  settled(): Promise<void> {
    return Promise.resolve();
  }

  /** Ask the runner how the run is doing, at most every `pollEveryMs`. */
  poll(): Promise<void> {
    if (!this.active || !this.run || this.launching !== null) return Promise.resolve();
    if (this.looking) return this.looking;
    if (this.deps.now() - this.lastLook < this.deps.pollEveryMs) return Promise.resolve();
    this.lastLook = this.deps.now();
    this.looking = this.look().finally(() => {
      this.looking = null;
    });
    return this.looking;
  }

  async stop(
    status: Extract<DevPreviewStatus, "off" | "stopped" | "failed"> = "off",
    message: string | null = null,
  ): Promise<void> {
    const run = this.run;
    this.epoch++;
    this.run = null;
    this.status = status;
    this.message = message;
    this.url = null;
    if (status === "off") this.startedAt = null;
    this.gone();
    if (!run) return;
    const stopping = this.sendStop(run).finally(() => this.stopping.delete(stopping));
    this.stopping.add(stopping);
    await stopping;
  }

  /**
   * The sandbox stopped or was rolled over (the lifecycle says so): its processes are gone with
   * it, so there is nothing to ask the runner. The preview shows as stopped, with why.
   */
  endedWithSandbox(message: string): void {
    if (!this.active) return;
    this.epoch++;
    this.run = null;
    this.status = "stopped";
    this.message = message;
    this.url = null;
    this.gone();
  }

  /** The app exits: nothing can be sent now, and the runner ends the run when its lease runs out. */
  killNow(): void {
    this.epoch++;
  }

  async ended(): Promise<void> {
    await Promise.all([...this.stopping].map((p) => p.catch(() => undefined)));
  }

  private fail(message: string): void {
    this.epoch++;
    this.run = null;
    this.status = "failed";
    this.message = message;
    this.url = null;
    this.gone();
  }

  private async sendStop(run: string): Promise<void> {
    const runner = this.deps.runner();
    // Not linked: the sandbox stopped (its processes with it), or the link is down and the
    // runner ends the run once it hears nothing more of it.
    if (!runner.isConnected()) return;
    try {
      await runner.request(
        { name: "harden.preview.stop", sessionId: this.target.sessionId ?? "", run },
        STOP_TIMEOUT_MS,
      );
    } catch (error) {
      this.deps.log?.(
        `[dev-preview] the sandbox's runner didn't confirm a stop (${errorMessage(error)}); it ends the run when its lease runs out`,
      );
    }
  }

  private async look(): Promise<void> {
    const run = this.run;
    const epoch = this.epoch;
    if (!run) return;
    let reply: unknown;
    try {
      reply = await this.deps.runner().request(
        {
          name: "harden.preview.status",
          sessionId: this.target.sessionId ?? "",
          run,
          since: this.next,
        },
        STATUS_TIMEOUT_MS,
      );
    } catch {
      if (epoch !== this.epoch) return;
      const now = this.deps.now();
      this.unreachableSince ??= now;
      if (now - this.unreachableSince >= this.deps.unreachableMs) {
        this.endWith(
          "The sandbox's runner can't be reached, so neither can its dev server. Restart it once the sandbox runs again.",
        );
      }
      return;
    }
    if (epoch !== this.epoch) return;
    this.unreachableSince = null;
    const state = HardenPreviewRunState.safeParse(reply);
    // Only an answer about this run counts; anything else says nothing about it.
    if (!state.success || state.data.run !== run) return;
    const answer = state.data;
    if (!answer.known) {
      this.endWith(
        "The sandbox's dev server is gone: the sandbox was stopped or its runner restarted. Restart it to run it again.",
      );
      return;
    }
    this.take(answer);
  }

  private endWith(message: string): void {
    this.epoch++;
    this.run = null;
    this.status = this.everRan ? "stopped" : "failed";
    this.message = message;
    this.url = null;
    this.gone();
  }

  private take(answer: HardenPreviewRunState): void {
    if (answer.next >= this.next) {
      for (const line of answer.lines) this.push(line);
      this.next = answer.next;
    }
    this.partial = stripTerminalCodes(answer.partial ?? "").slice(0, 4000);
    this.message = clean(answer.message);
    this.gateUsedAt = answer.gateIdleMs === null ? null : this.deps.now() - answer.gateIdleMs;
    const status = answer.status ?? "starting";
    if (status === "running") {
      const url = this.link(answer.url);
      // Running, but at no address this preview may link: it counts as still starting.
      this.status = url ? "running" : "starting";
      this.url = url;
      if (url) this.everRan = true;
      return;
    }
    this.url = null;
    this.status = status;
    if (status === "stopped" || status === "failed") {
      this.run = null;
      this.gone();
    }
  }

  /**
   * The link, from what the runner says answers: a loopback address (`localPreviewUrl`), on the
   * run's first port, or, for a command whose link comes from its output, on a port of the
   * preview range's kind (not one of the app's). The host is always `localhost`: the sandbox's.
   */
  private link(text: string | null): string | null {
    const found = text ? localPreviewUrl(text) : null;
    if (!found || !this.settings) return null;
    if (this.settings.urlFrom === "port" && found.port !== this.ports[0]) return null;
    if (found.port < 1024 || found.port > 65535 || this.deps.reserved().has(found.port)) {
      return null;
    }
    const parsed = new URL(found.url);
    return `${parsed.protocol}//localhost:${found.port}${parsed.pathname}${parsed.search}`;
  }

  private push(line: string): void {
    this.lines.push(stripTerminalCodes(line).slice(0, 4000));
    if (this.lines.length > DEV_PREVIEW_LOG_LINES) {
      this.lines.splice(0, this.lines.length - DEV_PREVIEW_LOG_LINES);
    }
  }
}
