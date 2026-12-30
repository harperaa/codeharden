import { type ChildProcess, spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { join, resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { stripVTControlCharacters } from "node:util";
import { agentEnv, ownNodeEnv } from "@codeden/providers";
import { redactUrls } from "../projects/detect";
import type { FromGuard, ToGuard } from "./guard";
import { endLeftovers, forgetRecord, parseRecord, recordsDir } from "./leftovers";
import type { Program } from "./ownership";

export function localUrl(output: string): string | null {
  const urls = output.matchAll(
    /\b(https?):\/\/(localhost|127\.0\.0\.1|0\.0\.0\.0|\[::1\]):(\d{1,5})(?=[/\s]|$)/gi,
  );
  for (const [, protocol, host, port] of urls) {
    if (!port || !host || !protocol || Number(port) < 1 || Number(port) > 65535) continue;
    return `${protocol.toLowerCase()}://${host === "0.0.0.0" ? "127.0.0.1" : host.toLowerCase()}:${port}/`;
  }
  return null;
}

/** How long a stop may take: several seconds when the computer is busy. */
const STOP_MS = 30_000;

/** Whether everything that ends with an app is gone; if not, which programs that may be. */
export interface Stopped {
  isGone: boolean;
  maybe: Program[];
}

/** The guard's script beside the bundle, or its source while developing. */
function guardArgs(): string[] {
  const here = import.meta.dirname;
  const bundled = resolve(here, "preview-guard.js");
  if (existsSync(bundled)) return [bundled];
  return ["--import", import.meta.resolve("tsx"), resolve(here, "guard.ts")];
}

/** What a guard of one command knows and does, seen from here (`guard.ts`). */
class Guarded {
  /** Resolves when the guard is gone, and with it everything it had to look after. */
  readonly over: Promise<void>;
  private readonly guard: ChildProcess;
  private readonly file: string;
  private answer: ((stopped: Stopped) => void) | null = null;
  private stopping: Promise<Stopped> | null = null;
  /** Its last word, whether everything is gone. Said, its end is no surprise. */
  private stopped: Stopped | null = null;

  constructor(
    home: string,
    order: Omit<Extract<ToGuard, { do: "start" }>, "do" | "file">,
    private readonly heard: {
      output: (text: string) => void;
      closed: (code: number | null) => void;
      failed: (reason: string) => void;
      stays: (programs: Program[]) => void;
    },
  ) {
    this.file = join(recordsDir(home), `${randomUUID()}.json`);
    // The app's own environment goes with the order. Options meant for its Node.js would only get
    // in the guard's way.
    const { NODE_OPTIONS: _, ...env } = process.env;
    this.guard = spawn(process.execPath, guardArgs(), {
      cwd: home,
      env: ownNodeEnv(env),
      // Or Windows would end it together with this process, before it could do its one job.
      detached: true,
      windowsHide: true,
      stdio: ["ignore", "ignore", "ignore", "ipc"],
    });
    this.guard.on("message", (message: FromGuard) => this.hear(message));
    this.over = new Promise((done) => {
      this.guard.once("error", (error) => {
        this.settle({ isGone: true, maybe: [] });
        heard.failed(error.message);
        done();
      });
      this.guard.once("exit", () => void this.left().finally(done));
    });
    // Neither keeps a server alive that has nothing else to do.
    this.guard.unref();
    this.guard.channel?.unref();
    this.tell({ do: "start", file: this.file, ...order });
  }

  private hear(message: FromGuard): void {
    if ("output" in message) this.heard.output(message.output);
    else if ("closed" in message) this.heard.closed(message.closed);
    else if ("failed" in message) this.heard.failed(message.failed);
    else if ("stays" in message) this.leaves(message.stays);
    else this.settle({ isGone: message.stopped, maybe: message.maybe });
  }

  /** Only told to someone who stopped the app: until then it is simply there. */
  private leaves(programs: Program[]): void {
    if (this.stopping && programs.length > 0) this.heard.stays(programs);
  }

  private settle(stopped: Stopped): void {
    this.stopped = stopped;
    this.answer?.(stopped);
  }

  tell(order: ToGuard): void {
    // One that is gone is noticed by its end.
    if (this.guard.connected) this.guard.send(order, () => {});
  }

  /** The guard is gone. If it was killed, what it knew is in its file, and is ended from here. */
  private async left(): Promise<void> {
    if (this.stopped) {
      // Killed after its last word, while it still looked around after the app.
      if (this.stopped.isGone && existsSync(this.file)) await this.clear();
      return;
    }
    this.settle({ isGone: await this.clear(), maybe: [] });
    this.heard.failed("The app was ended, because the process that watches over it was.");
  }

  private async clear(): Promise<boolean> {
    const record = parseRecord(this.file);
    if (record && !(await endLeftovers(record, STOP_MS))) return false;
    forgetRecord(this.file);
    return true;
  }

  /** Whether everything of the app is gone then. Asked twice, it is one stop. */
  stop(withinMs: number): Promise<Stopped> {
    this.stopping ??= this.askToStop(withinMs);
    return this.stopping;
  }

  private async askToStop(withinMs: number): Promise<Stopped> {
    if (!this.stopped && !this.guard.connected) await this.over;
    if (this.stopped) return this.stopped;
    const answered = new Promise<Stopped>((done) => {
      this.answer = done;
    });
    this.tell({ do: "stop", withinMs });
    // One that doesn't answer is ended, and its work is done from here (`left`).
    const late = setTimeout(() => this.guard.kill("SIGKILL"), withinMs + 5_000);
    try {
      return await answered;
    } finally {
      clearTimeout(late);
    }
  }
}

/** User-approved noninteractive commands: the package manager, shell and development server they
 * start included, all of it ends with the server (`guard.ts`). */
export class PreviewProcess {
  /** The commands that ran since the last stop, one after the other. */
  private apps: Guarded[] = [];
  /** The guards that are still there, which may be looking around after their app. */
  private readonly guards = new Set<Promise<void>>();

  constructor(
    private readonly home: string,
    private readonly projectId: string,
    /** Hears what of an app was left running after a stop, since someone may be using it. */
    private readonly stays: (programs: Program[]) => void,
  ) {}

  /**
   * Resolves with the command's exit code once nothing holds its output any more. `folder` is the
   * app's own checkout, with `cwd` in it.
   */
  run(
    { folder, cwd }: { folder: string; cwd: string },
    command: string,
    output: (s: string) => void,
  ): Promise<number | null> {
    const env = agentEnv({
      BROWSER: "none",
      NO_COLOR: "1",
      HOST: "127.0.0.1",
      GIT_TERMINAL_PROMPT: "0",
    });
    return new Promise((closed, reject) => {
      const app = new Guarded(
        this.home,
        { projectId: this.projectId, folder, cwd, command, env },
        {
          output: (text) => output(redactUrls(stripVTControlCharacters(text))),
          closed,
          failed: (reason) => reject(new Error(reason)),
          stays: this.stays,
        },
      );
      this.apps.push(app);
      const over = app.over.finally(() => this.guards.delete(over));
      this.guards.add(over);
    });
  }

  /** Where the app answers, which the next start of the server may want to know. */
  answersAt(address: string): void {
    this.apps.at(-1)?.tell({ do: "address", address });
  }

  /** Whether something still runs, if only what a command left behind when it ended. */
  get isRunning(): boolean {
    return this.guards.size > 0;
  }

  /**
   * Ends the app and what it started, whoever answers at its address then. When something of it
   * still runs and nobody can tell which program that is, only the person can end it, so it never
   * stands in the way of the next start.
   */
  async stop(withinMs = STOP_MS): Promise<Stopped> {
    const { apps } = this;
    const all = await Promise.all(apps.map((app) => app.stop(withinMs)));
    this.apps = this.apps.filter((app) => !apps.includes(app));
    return { isGone: all.every((s) => s.isGone), maybe: all.flatMap((s) => s.maybe) };
  }

  /** Waits for the guards, which run from CodeDen's own files, but not forever. */
  async settle(withinMs: number): Promise<void> {
    await Promise.race([Promise.all(this.guards), delay(withinMs, undefined, { ref: false })]);
  }
}
