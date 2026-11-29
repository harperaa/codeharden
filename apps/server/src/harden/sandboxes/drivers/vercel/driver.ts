import { createHash } from "node:crypto";
import { join } from "node:path";
import {
  type CloudBackendStatus,
  type CloudCapabilities,
  type CloudRunnerSnapshot,
  CloudSandboxSpec,
  type CloudSandboxSpecInit,
  type CloudSandboxSummary,
  CODEDEN_VERSION,
  type SandboxSize,
  VERCEL_DEFAULT_REGION,
} from "@codeden/contracts";
import type { LinkProcess } from "../../../../runner/transport-exec";
import { SANDBOX_LABELS } from "../../backend";
import {
  type CloudDriverEnv,
  type CloudRunReport,
  type CloudSandboxDriver,
  NO_DRIVER_ENV,
} from "../../driver";
import {
  NOT_SET_UP,
  planDetail,
  refused,
  VERCEL_CREDENTIALS,
  VERCEL_SDK_LABEL,
  vercelCapabilities,
  vercelHourlyUsd,
} from "./account";
import { deadline } from "./deadline";
import { vercelLink } from "./link";
import { LinkBook } from "./link-book";
import {
  httpStatusOf,
  type VercelClient,
  type VercelClientFactory,
  type VercelCredential,
  type VercelPlan,
  type VercelSandbox,
} from "./port";
import { prepareRunnerSnapshot } from "./prepare";
import { runnerRecipe, VERCEL_RUNNER_HOME } from "./recipe";
import { policyOf, runReports, summaryOf } from "./summary";

const ID = "vercel-sandbox" as const;
const MINUTE = 60_000;
/** A new run's first timeout; the lifecycle extends it while the session is active. */
const FIRST_RUN_MS = 60 * MINUTE;
/** A snapshot within a day of expiring is prepared again rather than used. */
const SNAPSHOT_MARGIN_MS = 24 * 3_600_000;

/** Where the driver keeps its own small state (the link commands), in the server's home. */
export function vercelRoot(home: string): string {
  return join(home, "harden-sandboxes", "vercel");
}

/** The runner snapshots the server prepared, from the settings file (one per region). */
export interface SnapshotBook {
  list(): CloudRunnerSnapshot[];
  set(list: CloudRunnerSnapshot[]): void;
}

export interface VercelDriverOptions {
  /** `<home>/harden-sandboxes/vercel`. */
  root: string;
  env?: CloudDriverEnv;
  installId?: string;
  log?: (message: string) => void;
  clients: VercelClientFactory;
  /** Each backend's book; this driver reads its own. */
  snapshots: (id: typeof ID) => SnapshotBook;
  /** The region chosen on the page (null: the provider's default). */
  region?: () => string | null;
  /** Waits between retries (tests give one that doesn't). */
  sleep?: (ms: number) => Promise<void>;
  now?: () => number;
  /** Builds the runner recipe (tests give a small one). */
  recipe?: () => ReturnType<typeof runnerRecipe>;
}

const CREDENTIALS = VERCEL_CREDENTIALS;

/**
 * Vercel Sandbox (`docs/codeharden-cloud-sandboxes.md` §4, §5, phase C7): persistent sandboxes
 * made from a runner snapshot, the whole runner started in each with `--backend vercel-sandbox`,
 * reached over a detached `codeden runner-link` (stdin written through the API, output read from
 * its logs). The credential is read from the keychain for each use, passed only to the SDK, and
 * scrubbed from every message; it never reaches a command, an environment, a file, a log or an
 * event. A call that would resume a stopped sandbox by itself (the SDK resumes on `runCommand`)
 * is refused instead: only `resume` starts a run.
 */
export class VercelSandboxDriver implements CloudSandboxDriver {
  readonly id = ID;
  readonly label = "Vercel Sandbox";
  readonly description =
    "Persistent cloud sandboxes on your Vercel team, billed to it. Off until you turn it on.";
  readonly credentials = CREDENTIALS;
  /** It bills an account: off until a person turns it on. */
  readonly defaultEnabled = false;
  private readonly env: CloudDriverEnv;
  private readonly links: LinkBook;
  private plan: VercelPlan = null;
  /** The last credential read, to scrub its values from messages. */
  private secrets: string[] = [];
  private cached: { key: string; client: Promise<VercelClient> } | null = null;
  private readonly preparing = new Map<string, Promise<{ image: string }>>();

  constructor(private readonly opts: VercelDriverOptions) {
    this.env = opts.env ?? NO_DRIVER_ENV;
    this.links = new LinkBook(opts.root, opts.log);
  }

  private now(): number {
    return this.opts.now?.() ?? Date.now();
  }

  private log(message: string): void {
    this.opts.log?.(this.scrub(message));
  }

  /** Any value of the credential, taken out of a message. */
  scrub(text: string): string {
    let out = text;
    for (const secret of this.secrets) if (secret) out = out.split(secret).join("***");
    return out;
  }

  private fail(error: unknown): never {
    const status = httpStatusOf(error);
    const message = this.scrub(error instanceof Error ? error.message : String(error));
    throw Object.assign(new Error(`Vercel: ${message}`), status === null ? {} : { status });
  }

  private async credential(): Promise<VercelCredential | null> {
    const [token, teamId, projectId] = await Promise.all(
      CREDENTIALS.map((field) => this.env.secret(field.key)),
    );
    if (!token || !teamId || !projectId) return null;
    this.secrets = [token];
    return { token, teamId, projectId };
  }

  private async client(): Promise<VercelClient> {
    const credential = await this.credential();
    if (!credential)
      throw new Error("Vercel Sandbox isn't set up: its access token, team and project are needed");
    const key = createHash("sha256")
      .update(`${credential.token}\0${credential.teamId}\0${credential.projectId}`)
      .digest("hex");
    if (this.cached?.key !== key) this.cached = { key, client: this.opts.clients(credential) };
    return this.cached.client;
  }

  /**
   * Run `fn` against the API within its deadline, waiting and trying again on 429 (the control
   * plane's rate limit). Every call the driver makes goes through here or `within`.
   */
  private async call<T>(fn: (client: VercelClient) => Promise<T>): Promise<T> {
    const sleep = this.opts.sleep ?? ((ms: number) => new Promise((r) => setTimeout(r, ms)));
    for (let attempt = 0; ; attempt++) {
      try {
        return await deadline(
          this.client().then((client) => fn(client)),
          "Vercel's API",
        );
      } catch (error) {
        if (httpStatusOf(error) === 429 && attempt < 4) {
          await sleep(1000 * 2 ** attempt);
          continue;
        }
        this.fail(error);
      }
    }
  }

  /** A call on a sandbox or command handle, within its deadline; its error scrubbed. */
  private within<T>(promise: Promise<T>, what: string): Promise<T> {
    return deadline(promise, what).catch((error: unknown) => this.fail(error));
  }

  capabilities(): CloudCapabilities {
    return vercelCapabilities(this.plan);
  }

  /** An hour of work at the region's rates, for every region it offers (the picker's figure). */
  hourlyEstimateUsd(size: SandboxSize, region: string | null): number | null {
    return vercelHourlyUsd(size, region);
  }

  /** Signed in and reachable (a list by this install's label), and the team's plan. */
  async test(): Promise<CloudBackendStatus> {
    const base = { backend: ID, version: VERCEL_SDK_LABEL };
    if (!(await this.credential())) return { ...base, ...NOT_SET_UP };
    try {
      const client = await this.client();
      await client.list({ key: SANDBOX_LABELS.install, value: this.opts.installId ?? "none" });
      this.plan = await client.plan().catch(() => null);
    } catch (error) {
      const reason = this.scrub(error instanceof Error ? error.message : String(error));
      return { ...base, ...refused(httpStatusOf(error), reason) };
    }
    const detail = planDetail(this.plan);
    return { ...base, available: true, code: "ok", reason: null, fix: null, detail };
  }

  private region(): string {
    return this.opts.region?.() ?? VERCEL_DEFAULT_REGION;
  }

  async prepare(onProgress: (line: string) => void): Promise<{ image: string }> {
    const region = this.region();
    let running = this.preparing.get(region);
    if (!running) {
      running = this.prepareIn(region, onProgress).finally(() => this.preparing.delete(region));
      this.preparing.set(region, running);
    }
    return running;
  }

  private async prepareIn(region: string, progress: (line: string) => void) {
    const recipe = (this.opts.recipe ?? (() => runnerRecipe(CODEDEN_VERSION)))();
    if (!recipe)
      throw new Error(
        "This build has no runner bundle to put in a Vercel sandbox (run `pnpm build` first)",
      );
    const book = this.opts.snapshots(ID);
    const stored = book.list();
    const same = stored.find((s) => s.region === region && s.digest === recipe.digest);
    if (same) {
      const found = await this.call((c) => c.snapshot(same.image));
      const fresh =
        found?.status === "created" &&
        (found.expiresAt === null || found.expiresAt - this.now() > SNAPSHOT_MARGIN_MS);
      if (fresh) return { image: same.image };
      progress(`The runner snapshot in ${region} has expired or is gone: preparing it again`);
    }
    const client = await this.client();
    const made = await prepareRunnerSnapshot({
      client,
      region,
      installId: this.opts.installId ?? "none",
      files: recipe.files,
      digest: recipe.digest,
      progress: (line) => progress(this.scrub(line)),
      scrub: (text) => this.scrub(text),
    }).catch((error: unknown) => this.fail(error));
    // One runner snapshot per region: the others there are deleted.
    for (const old of stored.filter((s) => s.region === region && s.image !== made.snapshotId)) {
      await this.call((c) => c.deleteSnapshot(old.image)).catch(() => undefined);
    }
    book.set([
      {
        image: made.snapshotId,
        region,
        version: CODEDEN_VERSION,
        digest: recipe.digest,
        createdAt: new Date(this.now()).toISOString(),
        sizeBytes: made.sizeBytes,
      },
      ...stored.filter((s) => s.region !== region),
    ]);
    return { image: made.snapshotId };
  }

  async create(init: CloudSandboxSpecInit): Promise<{ name: string }> {
    const spec = CloudSandboxSpec.parse(init);
    const name = `ch-${spec.recordId}`.toLowerCase();
    const tags = Object.fromEntries(Object.entries(spec.labels).slice(0, 5));
    const maxRun = this.capabilities().maxRunMs ?? FIRST_RUN_MS;
    try {
      await this.call((c) =>
        c.create({
          name,
          source: { type: "snapshot", snapshotId: spec.image },
          vcpus: spec.size.vcpus,
          region: spec.region ?? this.region(),
          timeoutMs: Math.min(FIRST_RUN_MS, maxRun),
          networkPolicy: policyOf(spec.network),
          tags,
          persistent: true,
          keepLastSnapshots: 1,
        }),
      );
      this.log(`vercel: made ${name} (${spec.size.label}, ${spec.network.mode} network)`);
      await this.untilRunning(name);
    } catch (error) {
      // Vercel may have made it (a create past its deadline, a run that never started): nothing
      // is left behind for the caller, which has no name to remove.
      await this.remove(name).catch((e: unknown) =>
        this.log(`vercel: ${name} couldn't be removed after a failed create: ${String(e)}`),
      );
      throw error;
    }
    return { name };
  }

  /** Wait (a minute at most) for the sandbox's run to start. */
  private async untilRunning(name: string): Promise<void> {
    const sleep = this.opts.sleep ?? ((ms: number) => new Promise((r) => setTimeout(r, ms)));
    for (let i = 0; i < 60; i++) {
      const box = await this.box(name);
      if (box?.status === "running") return;
      if (!box || box.status === "failed" || box.status === "aborted") break;
      await sleep(1000);
    }
    throw new Error(`The sandbox ${name} didn't start running`);
  }

  private box(name: string): Promise<VercelSandbox | null> {
    return this.call((c) => c.get(name));
  }

  /** The sandbox, running: refused when it isn't, so nothing here resumes it by itself. */
  private async running(name: string): Promise<VercelSandbox> {
    const box = await this.box(name);
    if (!box) throw new Error(`No Vercel sandbox named ${name}`);
    if (box.status !== "running")
      throw new Error(`The sandbox ${name} isn't running (${box.status})`);
    return box;
  }

  async get(name: string): Promise<CloudSandboxSummary | null> {
    const box = await this.box(name);
    return box ? summaryOf(box) : null;
  }

  async resume(name: string): Promise<void> {
    this.links.forget(name);
    await this.call((c) => c.resume(name));
    await this.untilRunning(name);
  }

  async stop(name: string): Promise<void> {
    const box = await this.box(name);
    this.links.forget(name);
    if (!box || box.status === "stopped" || box.status === "failed" || box.status === "aborted")
      return;
    await this.within(box.stop(), `Stopping ${name}`);
  }

  async remove(name: string): Promise<void> {
    const box = await this.box(name);
    this.links.forget(name);
    if (!box) return;
    await this.within(box.delete({ snapshots: true }), `Deleting ${name}`).catch(
      (error: unknown) => {
        if (httpStatusOf(error) !== 404) throw error;
      },
    );
    this.log(`vercel: deleted ${name} with its snapshots`);
  }

  async list(): Promise<CloudSandboxSummary[]> {
    const installId = this.opts.installId;
    if (!installId) return [];
    const all = await this.call((c) => c.list({ key: SANDBOX_LABELS.install, value: installId }));
    return all.map(summaryOf);
  }

  async start(name: string, cmd: string[]): Promise<{ id: string }> {
    const box = await this.running(name);
    const [command, ...args] = cmd;
    if (!command) throw new Error("No command to start");
    const started = await this.within(
      box.runCommand({ cmd: command, args }),
      `Starting ${command} in ${name}`,
    );
    this.links.setRunner(name, started.cmdId);
    return { id: started.cmdId };
  }

  exec(name: string, cmd: string[]): LinkProcess {
    const [command, ...args] = cmd;
    return vercelLink({
      log: (line) => this.log(`${name}: ${line}`),
      open: async () => {
        if (!command) throw new Error("No link command");
        const box = await this.running(name);
        // The link before this one may still be running with its stdin open: it goes first.
        const previous = this.links.link(name);
        if (previous) {
          await this.within(
            box.getCommand(previous).then((old) => old.kill("SIGKILL")),
            `Ending ${name}'s last link`,
          ).catch(() => undefined);
          this.links.setLink(name, null);
        }
        const link = await this.within(
          box.runCommand({ cmd: command, args, stdin: true }),
          `Linking to ${name}`,
        );
        this.links.setLink(name, link.cmdId);
        return link;
      },
    });
  }

  runnerHome(): string {
    return VERCEL_RUNNER_HOME;
  }

  async *logs(name: string, commandId: string, signal: AbortSignal): AsyncIterable<string> {
    const box = await this.running(name);
    const cmd = await this.within(box.getCommand(commandId), `Reading ${name}'s log`);
    // A stream: it lasts as long as the command runs, until `signal` ends it.
    for await (const out of cmd.logs(signal)) yield this.scrub(out.data);
  }

  async extend(name: string, ms: number): Promise<void> {
    const box = await this.running(name);
    await this.within(box.extendTimeout(ms), `Extending ${name}'s run`);
  }

  async runs(name: string): Promise<CloudRunReport[]> {
    const box = await this.box(name);
    if (!box) return [];
    return runReports(await this.within(box.runs(), `Reading ${name}'s runs`));
  }
}
