import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  HealthResponse,
  PROD_PREVIEW_LOG_LINES,
  PROD_PREVIEW_TAIL_LINES,
  type ProdPreviewHomeMode,
  type ProdPreviewStatus,
  type ProdPreviewStep,
  type ProdPreviewStepName,
  stripTerminalCodes,
} from "@codeden/contracts";
import type { PreviewProcess, SpawnPreview } from "@codeden/providers";
import { livePid } from "./home";

/**
 * One prod preview (`docs/codeharden-prod-preview.md`): the home step, then install, build and
 * start, one after the other, each a process of the dev preview's shared engine (its own process
 * group, ended by the process-family rule). The start's process is the built app's server; it is
 * ready once its `/api/health` answers.
 */

export interface RunDeps {
  spawn: SpawnPreview;
  fetch: typeof fetch;
  now: () => number;
  sleep: (ms: number) => Promise<void>;
  alive: (pid: number) => boolean;
  /** How long the built app may take to answer. */
  readyTimeoutMs: number;
  /** How long a process gets to end before it is forced to. */
  stopGraceMs: number;
}

export interface RunSpec {
  sessionId: string;
  projectId: string;
  /** The build folder: the approved commit's checkout (never the session's worktree). */
  cwd: string;
  /** The preview's data folder (`--home`). */
  home: string;
  port: number;
  homeMode: ProdPreviewHomeMode;
  credentials: boolean;
  branch: string | null;
  /** The commit that is built. */
  head: string;
  /**
   * `build`: install, build and the CLI's own stop (no credential, ever). `start`: the built
   * server (your credentials only with the tick).
   */
  envs: { build: NodeJS.ProcessEnv; start: NodeJS.ProcessEnv };
  /**
   * The commands, by step: the text shown (the app's own, with the home and port filled in) and
   * the program and arguments that are started, directly, with no shell, so no shell profile
   * adds to the step's environment.
   */
  commands: Record<Exclude<ProdPreviewStepName, "home">, StepCommand>;
  /** The built CLI's `stop --home <home>`, for a runner left after the server ended. */
  stopCommand: StepCommand;
  /**
   * Make and fill the home; throws with the reason. `signal` is aborted when the preview is
   * stopped: every git call it started ends at once, with everything that call started.
   */
  prepareHome: (log: (line: string) => void, signal: AbortSignal) => Promise<void>;
  /** After it answers: why it must not keep running (a copy it couldn't read), or null. */
  verify: (base: string, token: string) => Promise<string | null>;
}

/** One step's command: as shown, and as started (no shell). */
export interface StepCommand {
  text: string;
  argv: { file: string; args: string[] };
}

const POSIX_QUOTE = /'/g;
/** A path as one word for a POSIX shell. */
export function shellQuote(value: string): string {
  return `'${value.replace(POSIX_QUOTE, "'\\''")}'`;
}

const STEPS: ProdPreviewStepName[] = ["home", "install", "build", "start"];

export class ProdPreviewRun {
  status: ProdPreviewStatus = "building";
  message: string | null = null;
  version: string | null = null;
  readonly startedAt: number;
  readonly steps: ProdPreviewStep[];
  private readonly lines: string[] = [];
  private partial = "";
  private proc: PreviewProcess | null = null;
  private stopped = false;
  /** Aborted by a stop or a quit: what fills the home is ended, not waited for. */
  private readonly cancel = new AbortController();
  private finished: Promise<void> = Promise.resolve();

  constructor(
    readonly spec: RunSpec,
    private readonly deps: RunDeps,
  ) {
    this.startedAt = deps.now();
    this.steps = STEPS.map((name) => ({
      name,
      command: name === "home" ? homeText(spec.homeMode) : spec.commands[name].text,
      status: "waiting",
      startedAt: null,
      endedAt: null,
      exitCode: null,
    }));
  }

  get url(): string | null {
    return this.status === "running" ? `http://127.0.0.1:${this.spec.port}` : null;
  }

  get active(): boolean {
    return this.status === "building" || this.status === "starting" || this.status === "running";
  }

  log(): string[] {
    return this.partial ? [...this.lines, maskTokens(this.partial)] : [...this.lines];
  }

  tail(): string[] {
    return this.log().slice(-PROD_PREVIEW_TAIL_LINES);
  }

  /** Begin; resolves at once (the steps go on in the background). */
  begin(): void {
    this.finished = this.go().catch((error: unknown) => {
      if (this.stopped) return;
      this.fail(null, `The prod preview couldn't be started: ${String(error)}`);
    });
  }

  /** Resolves when the steps have ended (ready, failed or stopped). */
  settled(): Promise<void> {
    return this.finished;
  }

  /** The install token of the preview's home, for its link and its shutdown. */
  token(): string | null {
    try {
      const token = readFileSync(join(this.spec.home, "install-token"), "utf8").trim();
      return token || null;
    } catch {
      return null;
    }
  }

  private step(name: ProdPreviewStepName): ProdPreviewStep {
    return this.steps.find((s) => s.name === name) as ProdPreviewStep;
  }

  private mark(
    name: ProdPreviewStepName,
    status: ProdPreviewStep["status"],
    exitCode?: number | null,
  ) {
    const step = this.step(name);
    step.status = status;
    const at = new Date(this.deps.now()).toISOString();
    if (status === "running") step.startedAt = at;
    else step.endedAt = at;
    if (exitCode !== undefined) step.exitCode = exitCode;
  }

  private fail(name: ProdPreviewStepName | null, message: string): void {
    if (name) this.mark(name, "failed", this.step(name).exitCode);
    for (const s of this.steps) if (s.status === "waiting") s.status = "skipped";
    this.status = "failed";
    this.message = message;
  }

  private async go(): Promise<void> {
    this.mark("home", "running");
    try {
      await this.spec.prepareHome((line) => this.note(line), this.cancel.signal);
    } catch (error) {
      if (this.stopped) return;
      this.fail(
        "home",
        `The preview's home couldn't be made: ${error instanceof Error ? error.message : String(error)}`,
      );
      return;
    }
    if (this.stopped) return;
    this.mark("home", "done");
    for (const name of ["install", "build"] as const) {
      this.mark(name, "running");
      const exit = await this.runToEnd(this.spec.commands[name]);
      if (this.stopped) return;
      if (exit !== 0) {
        this.step(name).exitCode = exit;
        this.fail(
          name,
          `${name === "install" ? "Install" : "Build"} failed${exit === null ? "" : ` with exit code ${exit}`}.`,
        );
        return;
      }
      this.mark(name, "done", 0);
    }
    await this.launch();
  }

  /** Run a command to its end; its exit code (null when it couldn't start or was ended). */
  private async runToEnd(command: StepCommand): Promise<number | null> {
    this.note(`$ ${command.text}`);
    const proc = this.spawn(command, this.spec.envs.build);
    const exit = await proc.exited;
    // Whatever it left running in its group ends with it.
    proc.killNow();
    if (this.proc === proc) this.proc = null;
    if (exit.error) this.note(`couldn't be started: ${exit.error}`);
    return exit.error ? null : exit.code;
  }

  private spawn(command: StepCommand, env: NodeJS.ProcessEnv): PreviewProcess {
    const proc = this.deps.spawn({
      command: command.text,
      argv: command.argv,
      cwd: this.spec.cwd,
      env,
      onOutput: (text) => this.output(text),
    });
    this.proc = proc;
    return proc;
  }

  private async launch(): Promise<void> {
    this.mark("start", "running");
    this.status = "starting";
    this.note(`$ ${this.spec.commands.start.text}`);
    const proc = this.spawn(this.spec.commands.start, this.spec.envs.start);
    let exited = false;
    void proc.exited.then((exit) => {
      exited = true;
      if (this.stopped || this.proc !== proc) return;
      this.proc = null;
      proc.killNow();
      const how = exit.signal
        ? `was ended by ${exit.signal}`
        : `exited with code ${exit.code ?? "unknown"}`;
      if (this.status === "running") {
        this.status = "stopped";
        this.message = `The preview ${how}.`;
      } else {
        this.step("start").exitCode = exit.code;
        this.fail("start", `The built app ${how} before it answered.`);
      }
    });
    const deadline = this.deps.now() + this.deps.readyTimeoutMs;
    while (!this.stopped && !exited && this.deps.now() < deadline) {
      const health = await this.health();
      if (this.stopped || exited) return;
      if (health) {
        this.version = health;
        const token = this.token();
        const problem = token
          ? await this.spec.verify(`http://127.0.0.1:${this.spec.port}`, token)
          : "The preview's install token couldn't be read.";
        // It may have ended while it was read back: its exit already says so.
        if (this.stopped || exited) return;
        if (problem) {
          await this.end();
          this.fail("start", problem);
          return;
        }
        this.mark("start", "done");
        this.status = "running";
        return;
      }
      await this.deps.sleep(1_000);
    }
    if (this.stopped || exited) return;
    await this.end();
    this.fail(
      "start",
      `Nothing answered on port ${this.spec.port} after ${Math.round(this.deps.readyTimeoutMs / 1000)} seconds.`,
    );
  }

  /** The version line from `/api/health`, or null while it doesn't answer. */
  private async health(): Promise<string | null> {
    try {
      const res = await this.deps.fetch(`http://127.0.0.1:${this.spec.port}/api/health`, {
        signal: AbortSignal.timeout(2_000),
      });
      const parsed = HealthResponse.safeParse(await res.json());
      if (!parsed.success) return null;
      return `${parsed.data.hardenVersion ?? parsed.data.version} (from source)`;
    } catch {
      return null;
    }
  }

  /**
   * Stop it: the preview's own shutdown (which also stops its runner), then the process family
   * of what is left, then the built CLI's own `stop` if its runner still runs.
   */
  async stop(): Promise<void> {
    this.stopped = true;
    this.cancel.abort();
    this.status = "stopping";
    await this.end();
    this.status = "off";
    this.message = null;
  }

  private async end(): Promise<void> {
    const proc = this.proc;
    this.proc = null;
    const token = this.token();
    if (token) {
      await this.deps
        .fetch(`http://127.0.0.1:${this.spec.port}/api/shutdown`, {
          method: "POST",
          headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
          body: JSON.stringify({ stopRunner: true }),
          signal: AbortSignal.timeout(3_000),
        })
        .catch(() => undefined);
    }
    if (proc) {
      // The built app gets time to shut down by itself; an install or a build is just ended.
      const serving = this.step("start").status !== "waiting";
      if (serving) await Promise.race([proc.exited, this.deps.sleep(10_000)]);
      await proc.stop(this.deps.stopGraceMs);
    }
    if (livePid(join(this.spec.home, "runner", "runner.json"), this.deps.alive)) {
      this.note("$ the built CLI's stop, for the preview's runner");
      await this.runToEnd(this.spec.stopCommand);
    }
  }

  /** The app is quitting: ask the preview to shut down, then end what is left at once. */
  async quit(): Promise<void> {
    this.stopped = true;
    this.cancel.abort();
    const token = this.token();
    if (token) {
      await this.deps
        .fetch(`http://127.0.0.1:${this.spec.port}/api/shutdown`, {
          method: "POST",
          headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
          body: JSON.stringify({ stopRunner: true }),
          signal: AbortSignal.timeout(2_000),
        })
        .catch(() => undefined);
    }
    const proc = this.proc;
    this.proc = null;
    if (proc) await Promise.race([proc.exited, this.deps.sleep(3_000)]);
    proc?.killNow();
    this.status = "off";
  }

  note(line: string): void {
    if (this.partial) {
      this.push(this.partial);
      this.partial = "";
    }
    this.push(line);
  }

  private push(line: string): void {
    this.lines.push(maskTokens(stripTerminalCodes(line)).slice(0, 4000));
    if (this.lines.length > PROD_PREVIEW_LOG_LINES) {
      this.lines.splice(0, this.lines.length - PROD_PREVIEW_LOG_LINES);
    }
  }

  private output(text: string): void {
    const parts = (this.partial + text).split(/\r?\n|\r/);
    this.partial = (parts.pop() ?? "").slice(0, 4000);
    for (const part of parts) this.push(part);
  }
}

/**
 * The built app prints its address with its install token (`Open: …/?token=…`), and another
 * device may read this log: a token in a line is masked before the line is kept.
 */
export function maskTokens(line: string): string {
  return line.replace(/([?&]token=)[^\s&"'<>]+/gi, "$1[hidden]");
}

function homeText(mode: ProdPreviewHomeMode): string {
  const home =
    mode === "copy"
      ? "Copy your projects and settings into a new home"
      : mode === "kept"
        ? "Reuse the home kept from the last run"
        : "Make a new, empty home";
  return `${home}; check out the approved commit to build`;
}
