import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  type HardenPreviewRunState,
  type HardenPreviewStartCommand,
  RunnerCommand,
  RunnerCommandResults,
} from "@codeden/contracts";
import type { PreviewExit, PreviewProcess, SpawnSpec } from "@codeden/providers";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { RunnerCore } from "../src/commands";
import {
  closeHardenPreviews,
  executeHardenPreview,
  hardenPreviewSeam,
  sweepHardenPreviews,
} from "../src/harden/preview";

/**
 * Cloud sandboxes phase C5: the runner's side of a session's dev preview in its sandbox. The
 * commands arrive from the server; the runner runs them in the session's clone with the shared
 * engine, on free ports of the range it was given, and ends them by the process-family rule.
 * Scripted processes and ports: nothing real is started.
 */

class ScriptedProcess implements PreviewProcess {
  stopped = false;
  readonly started = "2026-11-28T10:00:00.000Z";
  private end!: (exit: PreviewExit) => void;
  readonly exited = new Promise<PreviewExit>((resolve) => {
    this.end = resolve;
  });
  constructor(
    readonly pid: number,
    readonly spec: SpawnSpec,
  ) {}
  exit(code: number): void {
    this.end({ code, signal: null });
  }
  async stop(): Promise<void> {
    this.stopped = true;
    this.end({ code: null, signal: "SIGTERM" });
  }
  killNow(): void {
    this.stopped = true;
  }
}

let home: string;
let clone: string;
let procs: ScriptedProcess[];
let listening: Set<number>;
let taken: Set<number>;
let clock: number;
let core: RunnerCore;

const SESSION = "sess-1";
const RUN = "a".repeat(32);

function start(over: Partial<HardenPreviewStartCommand> = {}): HardenPreviewStartCommand {
  return {
    name: "harden.preview.start",
    sessionId: SESSION,
    run: RUN,
    cwd: clone,
    command: "run-dev --port {port}",
    prepareCommand: null,
    portVars: ["PORT"],
    portCount: 1,
    portRange: { from: 43100, to: 43109 },
    avoid: [],
    urlFrom: "port",
    urlPattern: null,
    ...over,
  };
}

const status = (run = RUN, since = 0) =>
  executeHardenPreview(core, {
    name: "harden.preview.status",
    sessionId: SESSION,
    run,
    since,
  }) as Promise<HardenPreviewRunState>;

beforeEach(() => {
  home = realpathSync(mkdtempSync(join(tmpdir(), "harden-preview-")));
  clone = join(home, "ws", "clone-1");
  mkdirSync(clone, { recursive: true });
  procs = [];
  listening = new Set();
  taken = new Set();
  clock = Date.parse("2026-11-28T10:00:00.000Z");
  let pid = 7000;
  hardenPreviewSeam(home, {
    spawn: (spec) => {
      const proc = new ScriptedProcess(pid++, spec);
      procs.push(proc);
      return proc;
    },
    isListening: async (port) => listening.has(port),
    portIsFree: async (port) => !taken.has(port),
    now: () => clock,
    stopGraceMs: 0,
    leaseMs: 60_000,
  });
  core = { home, backend: "docker" } as RunnerCore;
});

afterEach(async () => {
  await closeHardenPreviews(core);
  hardenPreviewSeam(home, null);
  rmSync(home, { recursive: true, force: true });
});

describe("harden.preview.* on a sandbox runner", () => {
  it("are runner commands with checked results", () => {
    expect(RunnerCommand.safeParse(start()).success).toBe(true);
    // A command too long for a person's confirmed settings is no command at all.
    expect(RunnerCommand.safeParse(start({ command: "x".repeat(2001) })).success).toBe(false);
    expect(RunnerCommand.safeParse(start({ run: "not a run id" })).success).toBe(false);
    expect(
      RunnerCommandResults["harden.preview.start"].safeParse({ run: RUN, ports: [80] }).success,
    ).toBe(false);
  });

  it("runs the command in the session's clone on free ports of the range, and links once it listens", async () => {
    taken.add(43100);
    const started = await executeHardenPreview(core, start({ avoid: [43101] }));
    expect(started).toEqual({ run: RUN, ports: [43102] });
    expect(procs).toHaveLength(1);
    const spec = procs[0]?.spec as SpawnSpec;
    expect(spec.cwd).toBe(clone);
    expect(spec.command).toBe("run-dev --port 43102");
    expect(spec.env.PORT).toBe("43102");
    expect(spec.env.HOST).toBe("127.0.0.1");

    expect(await status()).toMatchObject({ known: true, status: "starting", url: null });
    listening.add(43102);
    procs[0]?.spec.onOutput("ready\npartly");
    const running = await status();
    expect(running).toMatchObject({ known: true, status: "running" });
    expect(running.url).toBe("http://localhost:43102");
    expect(running.lines).toEqual(["$ run-dev --port 43102", "ready"]);
    expect(running.partial).toBe("partly");
    // From where the server's copy ends: only what is new.
    expect((await status(RUN, running.next)).lines).toEqual([]);
  });

  it("prepares first, as a preview on this computer does", async () => {
    await executeHardenPreview(core, start({ prepareCommand: "install-deps" }));
    expect(procs[0]?.spec.command).toBe("install-deps");
    expect((await status()).status).toBe("preparing");
    procs[0]?.exit(0);
    await new Promise((resolve) => setImmediate(resolve));
    expect(procs[1]?.spec.command).toBe("run-dev --port 43100");
    expect((await status()).status).toBe("starting");
  });

  it("stop ends the run's processes, and the run is then unknown", async () => {
    await executeHardenPreview(core, start());
    const stopped = await executeHardenPreview(core, {
      name: "harden.preview.stop",
      sessionId: SESSION,
      run: RUN,
    });
    expect(stopped).toEqual({ stopped: true });
    expect(procs[0]?.stopped).toBe(true);
    expect(await status()).toMatchObject({ known: false, status: null });
  });

  it("answers about the run it was asked about only", async () => {
    await executeHardenPreview(core, start());
    const other = "b".repeat(32);
    expect(await status(other)).toMatchObject({ known: false, status: null, lines: [] });
    expect(
      await executeHardenPreview(core, {
        name: "harden.preview.stop",
        sessionId: SESSION,
        run: other,
      }),
    ).toEqual({ stopped: false });
    expect(procs[0]?.stopped).toBe(false);
  });

  it("a new start for the session replaces the one that runs", async () => {
    await executeHardenPreview(core, start());
    await executeHardenPreview(core, start({ run: "c".repeat(32) }));
    expect(procs[0]?.stopped).toBe(true);
    expect(await status()).toMatchObject({ known: false });
    expect(await status("c".repeat(32))).toMatchObject({ known: true });
  });

  it("refuses a folder outside its own workspace, a link out of it, and the home itself", async () => {
    const outside = realpathSync(mkdtempSync(join(tmpdir(), "harden-preview-out-")));
    try {
      symlinkSync(outside, join(home, "ws", "escape"));
      for (const cwd of [outside, join(home, "ws", "escape"), home, join(home, "ws", "nope")]) {
        await expect(executeHardenPreview(core, start({ cwd }))).rejects.toThrow();
      }
      expect(procs).toHaveLength(0);
    } finally {
      rmSync(outside, { recursive: true, force: true });
    }
  });

  it("refuses on the app's own runner, whose previews the app runs itself", async () => {
    const local = { home, backend: "local" } as RunnerCore;
    await expect(executeHardenPreview(local, start())).rejects.toThrow(/run by the app/);
    expect(procs).toHaveLength(0);
  });

  it("ends a run the server stopped asking about, after its lease", async () => {
    await executeHardenPreview(core, start());
    clock += 30_000;
    await status();
    clock += 59_000;
    await sweepHardenPreviews(home);
    expect(procs[0]?.stopped).toBe(false);
    clock += 1_000;
    await sweepHardenPreviews(home);
    expect(procs[0]?.stopped).toBe(true);
  });

  it("the runner's close ends every run", async () => {
    await executeHardenPreview(core, start());
    await closeHardenPreviews(core);
    expect(procs[0]?.stopped).toBe(true);
  });
});
