import type { PreviewExit, PreviewProcess, SpawnSpec } from "@codeden/providers";
import { hardenPreviewSeam } from "@codeden/runner";
import { Hono } from "hono";
import { devPreviewRoutes } from "../../src/routes/dev-preview";
import { errorResponse } from "../../src/routes/validate";
import type { AppServices } from "../../src/services/container";

/** A preview process inside a sandbox's runner, scripted: the test decides how it ends. */
export class SandboxProcess implements PreviewProcess {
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
  /** The command ends by itself. */
  exit(code: number): void {
    this.end({ code, signal: null });
  }
  async stop(): Promise<void> {
    this.stopped = true;
    this.end({ code: null, signal: "SIGTERM" });
  }
  killNow(): void {
    this.stopped = true;
    this.end({ code: null, signal: "SIGKILL" });
  }
}

/** What runs in a sandbox runner's previews: scripted processes and ports, nothing real. */
export interface SandboxPreviewSeam {
  procs: SandboxProcess[];
  /** Ports something "listens" on inside the sandbox. */
  listening: Set<number>;
  running(): SandboxProcess[];
  /** Point another runner home (a second sandbox) at the same scripted processes. */
  attach(home: string): void;
  detach(): void;
}

export function sandboxPreviewSeam(
  opts: {
    /** Which ports count as free (default: all): a file with real servers on them picks its own. */
    portIsFree?: (port: number) => Promise<boolean>;
  } = {},
): SandboxPreviewSeam {
  const procs: SandboxProcess[] = [];
  const listening = new Set<number>();
  const homes: string[] = [];
  let pid = 9000;
  const seam = {
    spawn: (spec: SpawnSpec) => {
      const proc = new SandboxProcess(pid++, spec);
      procs.push(proc);
      return proc;
    },
    isListening: async (port: number) => listening.has(port),
    portIsFree: opts.portIsFree ?? (async () => true),
    stopGraceMs: 0,
    leaseMs: null,
  };
  return {
    procs,
    listening,
    running: () => procs.filter((p) => !p.stopped),
    attach(home) {
      homes.push(home);
      hardenPreviewSeam(home, seam);
    },
    detach() {
      for (const home of homes) hardenPreviewSeam(home, null);
    },
  };
}

/** `/api/dev-preview` as this computer (`127.0.0.1`) or another device calls it. */
export function devPreviewCaller(services: AppServices) {
  const app = new Hono()
    .onError((e, c) => errorResponse(e, c))
    .route("/", devPreviewRoutes(services));
  return async (method: string, path: string, body?: unknown, peer = "127.0.0.1") => {
    const res = await app.request(
      path,
      {
        method,
        headers: { "content-type": "application/json" },
        body: body === undefined ? undefined : JSON.stringify(body),
      },
      { incoming: { socket: { remoteAddress: peer } } },
    );
    const text = await res.text();
    return { status: res.status, body: text ? JSON.parse(text) : null };
  };
}
