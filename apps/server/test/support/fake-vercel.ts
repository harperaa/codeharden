import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { PassThrough } from "node:stream";
import { parseArgs } from "node:util";
import { RunnerBackendId } from "@codeden/contracts";
import { startRunner } from "@codeden/runner";
import { runRunnerLink } from "@codeden/runner/link";
import type {
  VercelClient,
  VercelCommand,
  VercelCreateParams,
  VercelCredential,
  VercelLogLine,
  VercelPlan,
  VercelRun,
  VercelRunParams,
  VercelSandbox,
  VercelSnapshotInfo,
  VercelStatus,
} from "../../src/harden/sandboxes/drivers/vercel/port";
import { VERCEL_RUNNER_HOME } from "../../src/harden/sandboxes/drivers/vercel/recipe";
import { FakeVercelProxy } from "./fake-vercel-proxy";

/**
 * A scripted `@vercel/sandbox` for the Vercel driver's tests (phase C7): no network, no account.
 * It keeps sandboxes, their runs and snapshots in memory, records every call with what it was
 * given (so a test can grep them for the token), and runs two commands for real, in process: the
 * runner (`codeden-runner --home …`, a `startRunner` with a home of its own per sandbox) and the
 * link (`codeden runner-link`, its own code over pipes, stdin fed by `writeStdin`, output read
 * back through `logs()`). Anything else "runs" and exits 0.
 */

type Runner = Awaited<ReturnType<typeof startRunner>>;

export interface FakeVercelCommand extends VercelCommand {
  readonly cmd: string;
  readonly args: string[];
  readonly sudo: boolean;
  /** Each `writeStdin` request's data, in order. */
  readonly writes: string[];
  /** Each request's bytes as sent (the link sends bytes, C7 review I1). */
  readonly bytes: Buffer[];
  killed: boolean;
  ended: boolean;
}

interface Box {
  name: string;
  status: VercelStatus;
  params: VercelCreateParams;
  createdAt: number;
  runStartedAt: number | null;
  expiresAt: number | null;
  runs: VercelRun[];
  commands: Map<string, FakeVercelCommand>;
  files: Map<string, Uint8Array>;
  runner: Runner | null;
  dir: string;
  /** Snapshots taken of it. */
  snapshots: string[];
  /** Its exposed ports, saved with it (C9); routed only while it runs. */
  ports?: number[];
}

export class FakeVercel {
  readonly boxes = new Map<string, Box>();
  readonly snapshots = new Map<string, VercelSnapshotInfo & { sandbox: string }>();
  /** Every call: its name and the JSON of what it was given. */
  readonly calls: { op: string; args: string }[] = [];
  /** The credentials each client was made with (never shown back, only checked). */
  readonly credentials: VercelCredential[] = [];
  plan: VercelPlan = "pro";
  /** Calls to fail with HTTP 429 before answering, by op. */
  readonly rateLimited = new Map<string, number>();
  /** The next `writeStdin` of a link fails (a write that broke for good). */
  failNextWrite = false;
  /** Gate each `writeStdin` until a test lets it through (to see batching). */
  holdWrites: Array<() => void> | null = null;
  now: () => number = () => Date.now();
  /** `create` waits for this before the sandbox exists (a create slower than its deadline). */
  gateCreate: Promise<void> | null = null;
  /** `kill` of a command fails (a previous link that can't be ended). */
  failKill = false;
  /** `kill` of a command that has already exited fails, as an API may refuse it. */
  killEndedFails = false;
  /**
   * Set: the runner command returns at once and the runner starts only once this settles (a
   * detached start on Vercel, where the first link can come before the runner listens).
   */
  runnerGate: Promise<void> | null = null;
  /** Set: the runner command prints this on stderr and exits 1 instead of starting. */
  runnerCrash: string | null = null;
  /** Lines the runner command prints when it starts (its log, C8). */
  runnerOutput: string[] = [];
  /** `setPorts` is accepted but the routes stay (a close Vercel doesn't carry out, C9). */
  routesStick = false;
  /** `setPorts` fails with this when set. */
  failSetPorts: Error | null = null;
  /** The network proxy: policies, header rules and the probe's answers (C8). */
  readonly proxy = new FakeVercelProxy(() => this.now());
  private ids = 0;

  constructor(private readonly root: string) {}

  /** The factory the driver gets (`vercelDriverSeam.clients`). */
  readonly clients = async (credential: VercelCredential): Promise<VercelClient> => {
    this.credentials.push(credential);
    return this.client();
  };

  /** Calls that never answer, by op (`create` still makes the sandbox first, as a slow API may). */
  readonly hang = new Set<string>();

  /** Refuse every call with this HTTP status (401: a bad token), and this message. */
  refuse: { status: number; message: string } | null = null;

  private record(op: string, args: unknown = null) {
    this.calls.push({ op, args: JSON.stringify(args ?? null) });
    if (this.refuse) {
      throw Object.assign(new Error(this.refuse.message), {
        response: { status: this.refuse.status },
      });
    }
    const left = this.rateLimited.get(op) ?? 0;
    if (left > 0) {
      this.rateLimited.set(op, left - 1);
      throw Object.assign(new Error("Too Many Requests"), { response: { status: 429 } });
    }
  }

  private id(prefix: string): string {
    this.ids += 1;
    return `${prefix}_${this.ids}`;
  }

  /** Stop a sandbox's run as Vercel would (its timeout, or a request): processes end. */
  async halt(name: string, reason = "requested"): Promise<void> {
    const box = this.boxes.get(name);
    if (box?.status !== "running") return;
    for (const cmd of box.commands.values()) void cmd.kill("SIGKILL").catch(() => undefined);
    const runner = box.runner;
    box.runner = null;
    await runner?.close().catch(() => undefined);
    const startedAt = box.runStartedAt ?? this.now();
    box.runs.push({
      id: this.id("sess"),
      status: "stopped",
      region: box.params.region,
      vcpus: box.params.vcpus,
      memoryMb: box.params.vcpus * 2048,
      startedAt,
      stoppedAt: this.now(),
      durationMs: this.now() - startedAt,
      activeCpuMs: Math.round((this.now() - startedAt) / 10),
      ingressBytes: 1000,
      egressBytes: 2000,
      stopReason: reason,
    });
    box.status = "stopped";
    box.runStartedAt = null;
    box.expiresAt = null;
    this.proxy.stopped(name);
  }

  /** Every process of every sandbox ends (the test's clean-up). */
  async close(): Promise<void> {
    for (const name of this.boxes.keys()) await this.halt(name);
  }

  private client(): VercelClient {
    return {
      create: async (params) => {
        this.record("create", params);
        // A slow API: the sandbox appears only once the test lets it (review of C7, I2).
        if (this.gateCreate) await this.gateCreate;
        const at = this.now();
        const box: Box = {
          name: params.name,
          status: "running",
          params,
          createdAt: at,
          runStartedAt: at,
          expiresAt: at + params.timeoutMs,
          runs: [],
          commands: new Map(),
          files: new Map(),
          runner: null,
          dir: join(this.root, params.name),
          snapshots: [],
        };
        mkdirSync(box.dir, { recursive: true });
        this.boxes.set(params.name, box);
        this.proxy.created(params.name, params.networkPolicy);
        if (this.hang.has("create")) await new Promise(() => undefined);
        return this.sandbox(box);
      },
      get: async (name) => {
        this.record("get", { name });
        if (this.hang.has("get")) await new Promise(() => undefined);
        const box = this.boxes.get(name);
        return box ? this.sandbox(box) : null;
      },
      resume: async (name) => {
        this.record("resume", { name });
        const box = this.boxes.get(name);
        if (!box) throw Object.assign(new Error("not found"), { response: { status: 404 } });
        if (box.status !== "running") {
          box.status = "running";
          box.runStartedAt = this.now();
          box.expiresAt = this.now() + box.params.timeoutMs;
          this.proxy.resumed(name);
        }
        return this.sandbox(box);
      },
      list: async (tag) => {
        this.record("list", tag);
        return [...this.boxes.values()]
          .filter((b) => b.params.tags[tag.key] === tag.value)
          .map((b) => this.info(b));
      },
      snapshot: async (id) => {
        this.record("snapshot.get", { id });
        const snap = this.snapshots.get(id);
        return snap ? { ...snap } : null;
      },
      snapshots: async (sandbox) => {
        this.record("snapshot.list", { sandbox });
        return [...this.snapshots.values()]
          .filter((s) => s.sandbox === sandbox)
          .map(({ sandbox: _, ...s }) => ({ ...s }));
      },
      deleteSnapshot: async (id) => {
        this.record("snapshot.delete", { id });
        this.snapshots.delete(id);
      },
      plan: async () => {
        this.record("plan");
        return this.plan;
      },
    };
  }

  private info(box: Box) {
    const totals = box.runs.reduce(
      (t, r) => ({
        cpu: t.cpu + (r.activeCpuMs ?? 0),
        wall: t.wall + (r.durationMs ?? 0),
        rx: t.rx + (r.ingressBytes ?? 0),
        tx: t.tx + (r.egressBytes ?? 0),
      }),
      { cpu: 0, wall: 0, rx: 0, tx: 0 },
    );
    return {
      name: box.name,
      status: box.status,
      region: box.params.region,
      vcpus: box.params.vcpus,
      memoryMb: box.params.vcpus * 2048,
      createdAt: box.createdAt,
      statusUpdatedAt: box.runStartedAt,
      expiresAt: box.expiresAt,
      tags: { ...box.params.tags },
      totalActiveCpuMs: totals.cpu,
      totalDurationMs: totals.wall,
      totalIngressBytes: totals.rx,
      totalEgressBytes: totals.tx,
    };
  }

  private sandbox(box: Box): VercelSandbox {
    return {
      ...this.info(box),
      runCommand: async (params) => this.run(box, params),
      getCommand: async (cmdId) => {
        this.record("command.get", { name: box.name, cmdId });
        const cmd = box.commands.get(cmdId);
        if (!cmd) throw Object.assign(new Error("no such command"), { response: { status: 404 } });
        return cmd;
      },
      writeFiles: async (files) => {
        this.record(
          "writeFiles",
          files.map((f) => ({ path: f.path, bytes: f.content.length })),
        );
        for (const f of files) box.files.set(f.path, f.content);
      },
      stop: async () => {
        this.record("stop", { name: box.name });
        await this.halt(box.name);
      },
      delete: async (opts) => {
        this.record("delete", { name: box.name, ...opts });
        await this.halt(box.name);
        if (opts.snapshots) for (const id of box.snapshots) this.snapshots.delete(id);
        this.boxes.delete(box.name);
      },
      extendTimeout: async (ms) => {
        this.record("extendTimeout", { name: box.name, ms });
        if (box.expiresAt !== null) box.expiresAt += ms;
      },
      snapshot: async (expirationMs) => {
        this.record("snapshot", { name: box.name, expirationMs });
        await this.halt(box.name, "snapshot");
        const id = this.id("snap");
        box.snapshots.push(id);
        this.snapshots.set(id, {
          id,
          sandbox: box.name,
          status: "created",
          sizeBytes: 1_500_000_000,
          expiresAt: this.now() + expirationMs,
          region: box.params.region,
        });
        return { snapshotId: id, sizeBytes: 1_500_000_000 };
      },
      runs: async () => {
        this.record("runs", { name: box.name });
        return box.runs.map((r) => ({ ...r }));
      },
      updatePolicy: async (policy, opts) => {
        this.record("updatePolicy", { name: box.name, save: opts.save, policy });
        if (!opts.save && box.status !== "running") throw new Error("no running session");
        this.proxy.update(box.name, policy, { ...opts, running: box.status === "running" });
      },
      routes: this.routesOf(box),
      setPorts: async (ports) => {
        this.record("setPorts", { name: box.name, ports });
        if (this.failSetPorts) throw this.failSetPorts;
        if (!this.routesStick || ports.length > 0) box.ports = [...ports];
        return this.routesOf(box);
      },
    };
  }

  /** A running sandbox's routes: one public address per exposed port. */
  routesOf(box: Box): { port: number; url: string }[] {
    if (box.status !== "running") return [];
    return (box.ports ?? []).map((port) => ({
      port,
      url: `https://${box.name}-${port}.vercel.run`,
    }));
  }

  /** The sandbox's directory a path inside it maps to (the runner's home). */
  private local(box: Box, path: string | undefined): string {
    return path === VERCEL_RUNNER_HOME ? join(box.dir, "home") : join(box.dir, "other");
  }

  private async run(box: Box, params: VercelRunParams): Promise<FakeVercelCommand> {
    this.record("runCommand", params);
    if (box.status !== "running") {
      throw new Error(`the scripted sandbox ${box.name} isn't running (the SDK would resume it)`);
    }
    const cmdId = this.id("cmd");
    const out = new PassThrough({ objectMode: true });
    const done: { code: number | null; resolve: (code: number) => void } = {
      code: null,
      resolve: () => undefined,
    };
    const exited = new Promise<number>((resolve) => {
      done.resolve = resolve;
    });
    const stdin = new PassThrough();
    const abort = new AbortController();
    const fake = this;
    const command: FakeVercelCommand = {
      cmdId,
      cmd: params.cmd,
      args: params.args,
      sudo: params.sudo ?? false,
      writes: [],
      bytes: [],
      killed: false,
      ended: false,
      get exitCode() {
        return done.code;
      },
      async writeStdin(data) {
        fake.record("writeStdin", { cmdId, bytes: data.length });
        if (fake.holdWrites) await new Promise<void>((r) => fake.holdWrites?.push(r));
        if (fake.failNextWrite) {
          fake.failNextWrite = false;
          throw new Error("stdin write failed");
        }
        if (command.ended) throw new Error("the command has exited");
        command.writes.push(Buffer.from(data).toString("utf8"));
        command.bytes.push(Buffer.from(data));
        stdin.write(Buffer.from(data));
      },
      async closeStdin() {
        stdin.end();
      },
      async kill() {
        if (fake.failKill) throw new Error("kill failed");
        if (command.ended) {
          if (fake.killEndedFails) throw new Error("the command has already finished");
          return;
        }
        command.killed = true;
        abort.abort();
        end(137);
      },
      async *logs(signal) {
        const iterator = out[Symbol.asyncIterator]();
        // Ended by its signal even while waiting, as the SDK's request is.
        const aborted = new Promise<{ done: true; value: undefined }>((resolve) => {
          if (signal.aborted) resolve({ done: true, value: undefined });
          signal.addEventListener("abort", () => resolve({ done: true, value: undefined }), {
            once: true,
          });
        });
        while (!signal.aborted) {
          const next = await Promise.race([iterator.next(), aborted]);
          if (next.done) return;
          yield next.value as VercelLogLine;
        }
      },
      async wait() {
        return { exitCode: await exited };
      },
    };
    const end = (code: number) => {
      if (command.ended) return;
      command.ended = true;
      done.code = code;
      out.end();
      done.resolve(code);
    };
    box.commands.set(cmdId, command);
    const home = this.local(box, params.args[params.args.indexOf("--home") + 1]);
    if (params.cmd === "codeden-runner") {
      const { values } = parseArgs({
        args: params.args,
        options: {
          home: { type: "string" },
          backend: { type: "string" },
          fake: { type: "boolean", default: false },
          "no-builtin": { type: "boolean", default: false },
        },
      });
      mkdirSync(home, { recursive: true });
      for (const line of this.runnerOutput) out.write({ stream: "stderr", data: `${line}\n` });
      const start = async () => {
        if (this.runnerCrash !== null) {
          out.write({ stream: "stderr", data: `${this.runnerCrash}\n` });
          end(1);
          return;
        }
        box.runner ??= await startRunner({
          home,
          backend: RunnerBackendId.parse(values.backend),
          enableFakeProvider: values.fake,
          builtinProviders: !values["no-builtin"],
          hardenUserHome: join(box.dir, "user"),
          log: () => undefined,
        });
      };
      // Detached, as on Vercel: the call returns as the process starts, before it listens.
      if (this.runnerGate) void this.runnerGate.then(start);
      else await start();
    } else if (params.cmd === "codeden" && params.args[0] === "runner-link") {
      const stdout = new PassThrough();
      const stderr = new PassThrough();
      stdout.on("data", (chunk: Buffer) => out.write({ stream: "stdout", data: chunk.toString() }));
      stderr.on("data", (chunk: Buffer) => out.write({ stream: "stderr", data: chunk.toString() }));
      void runRunnerLink({ home, stdin, stdout, stderr, signal: abort.signal }).then((code) =>
        end(code),
      );
    } else if (params.cmd === "env" && params.args.includes("-e")) {
      // The driver's probe: `env NODE_USE_SYSTEM_CA=1 node -e <script> <url> <headers>`.
      const [url, headers] = params.args.slice(-2);
      const status = this.proxy.answer(box.name, url ?? "", JSON.parse(headers ?? "{}"));
      setImmediate(() => {
        out.write({
          stream: "stdout",
          data: status === null ? "error:EPROTO\n" : `status:${status}\n`,
        });
        end(0);
      });
    } else if (params.cmd === "cat") {
      // Echoes its stdin back as output, until killed: a link with no runner behind it.
      stdin.on("data", (chunk: Buffer) => out.write({ stream: "stdout", data: chunk.toString() }));
    } else {
      setImmediate(() => {
        out.write({ stream: "stdout", data: "step: done\n" });
        end(0);
      });
    }
    return command;
  }

  /** The commands of a sandbox, oldest first. */
  commandsOf(name: string): FakeVercelCommand[] {
    return [...(this.boxes.get(name)?.commands.values() ?? [])];
  }
}
