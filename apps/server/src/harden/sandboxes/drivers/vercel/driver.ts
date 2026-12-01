import { join } from "node:path";
import {
  type CloudAccountPlan,
  type CloudBackendStatus,
  type CloudCapabilities,
  type CloudRunnerSnapshot,
  CloudSandboxSpec,
  type CloudSandboxSpecInit,
  type CloudSandboxSummary,
  CODEDEN_VERSION,
  type SandboxSize,
  VERCEL_DEFAULT_REGION,
  VERCEL_SETUP_GUIDE,
} from "@codeden/contracts";
import type { LinkProcess } from "../../../../runner/transport-exec";
import { SANDBOX_LABELS } from "../../backend";
import type {
  CloudDriverEnv,
  CloudProbe,
  CloudProxyPolicy,
  CloudRunReport,
  CloudSandboxDriver,
  CloudStoredSnapshot,
} from "../../driver";
import { findRunnerBundle, type RunnerBundleLookup } from "../../runner-bundle";
import {
  NOT_SET_UP,
  refused,
  VERCEL_CREDENTIALS,
  VERCEL_SDK_LABEL,
  vercelCapabilities,
  vercelHourlyUsd,
} from "./account";
import { VercelApi } from "./api";
import { setGitIdentity } from "./identity";
import { vercelLink } from "./link";
import { LinkBook } from "./link-book";
import { LinkOpener } from "./link-open";
import { planDetailText, VercelPlanState } from "./plan";
import { httpStatusOf, type VercelClientFactory } from "./port";
import { closeVercelPort, openVercelPort } from "./ports";
import { prepareRunnerSnapshot } from "./prepare";
import { policySecrets, runProbe, vercelPolicy } from "./proxy";
import { runnerRecipe, VERCEL_RUNNER_HOME } from "./recipe";
import { vercelStorage, vercelTransferGbUsd } from "./storage";
import { policyOf, runReports, summaryOf } from "./summary";

const ID = "vercel-sandbox" as const;
const MINUTE = 60_000;
/** A new run's first timeout; the lifecycle extends it while the session is active. */
const FIRST_RUN_MS = 60 * MINUTE;
/** A snapshot within a day of expiring is prepared again rather than used. */
const SNAPSHOT_MARGIN_MS = 24 * 3_600_000;
/** A create's whole budget, under the generic layer's 120 s deadline for `create`. */
const CREATE_BUDGET_MS = 100_000;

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
  /** The team's plan as a person stated it on the card (null: not stated). */
  statedPlan?: () => string | null;
  /** Waits between retries (tests give one that doesn't). */
  sleep?: (ms: number) => Promise<void>;
  now?: () => number;
  /** Builds the runner recipe (tests give a small one). */
  recipe?: () => ReturnType<typeof runnerRecipe>;
  /** Finds the runner bundle (tests stand in for a build without one). */
  bundle?: () => RunnerBundleLookup;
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
export class VercelSandboxDriver extends VercelApi implements CloudSandboxDriver {
  readonly id = ID;
  readonly label = "Vercel Sandbox";
  readonly description =
    "Persistent cloud sandboxes on your Vercel team, billed to it. Off until you turn it on.";
  readonly credentials = CREDENTIALS;
  readonly setupGuide = VERCEL_SETUP_GUIDE;
  /** It bills an account: off until a person turns it on. */
  readonly defaultEnabled = false;
  private readonly links: LinkBook;
  /** The team's plan: read at each check, else stated on the card (`plan.ts`). */
  private readonly plans = new VercelPlanState(() => this.opts.statedPlan?.());
  private readonly preparing = new Map<string, Promise<{ image: string }>>();

  constructor(private readonly opts: VercelDriverOptions) {
    super(opts);
    this.links = new LinkBook(opts.root, opts.log);
    this.opener = new LinkOpener({
      links: this.links,
      running: (name) => this.running(name),
      within: (work, what) => this.within(work, what),
    });
  }

  private readonly opener: LinkOpener;

  private now(): number {
    return this.opts.now?.() ?? Date.now();
  }

  capabilities(): CloudCapabilities {
    return vercelCapabilities(this.plans.effective());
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
      this.plans.record(
        await client.plan().then(
          (plan) => ({ plan }),
          (error: unknown) => ({ error }),
        ),
      );
    } catch (error) {
      const reason = this.scrub(error instanceof Error ? error.message : String(error));
      return { ...base, ...refused(httpStatusOf(error), reason) };
    }
    const plan = this.plans.view();
    const detail = planDetailText(this.plans.effective(), plan.source);
    return { ...base, available: true, code: "ok", reason: null, fix: null, detail };
  }

  private region(): string {
    return this.opts.region?.() ?? VERCEL_DEFAULT_REGION;
  }

  /** The runner bundle's lookup; none to ask when a test gives the recipe alone. */
  private bundle(): RunnerBundleLookup | null {
    if (this.opts.bundle) return this.opts.bundle();
    return this.opts.recipe ? null : findRunnerBundle();
  }

  /** Why this build can't prepare the runner snapshot (it has no runner bundle); null if it can. */
  prepareBlocked(): string | null {
    return this.bundle()?.problem ?? null;
  }

  async prepare(
    onProgress: (line: string) => void,
    hooks?: { beforeRemove?: (name: string) => Promise<void> },
  ): Promise<{ image: string }> {
    const region = this.region();
    let running = this.preparing.get(region);
    if (!running) {
      running = this.prepareIn(region, onProgress, hooks?.beforeRemove).finally(() =>
        this.preparing.delete(region),
      );
      this.preparing.set(region, running);
    }
    return running;
  }

  private async prepareIn(
    region: string,
    progress: (line: string) => void,
    beforeRemove?: (name: string) => Promise<void>,
  ) {
    // The recipe and the reason it can't be made come from the one lookup.
    const recipe = this.opts.recipe
      ? this.opts.recipe()
      : runnerRecipe(CODEDEN_VERSION, this.bundle()?.source ?? null);
    if (!recipe) {
      throw new Error(
        this.bundle()?.problem ?? "This build has no runner bundle to put in a Vercel sandbox",
      );
    }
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
      beforeRemove,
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
    const name = this.nameFor(spec.recordId);
    const tags = Object.fromEntries(Object.entries(spec.labels).slice(0, 5));
    const maxRun = this.capabilities().maxRunMs ?? FIRST_RUN_MS;
    // The whole create stays inside the generic 120 s deadline (review of C7, I2): waiting for
    // the run to start uses only what is left of the budget.
    const until = this.now() + CREATE_BUDGET_MS;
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
      await this.untilRunning(name, until);
      await this.within(
        this.running(name).then((box) => setGitIdentity(box, spec.gitIdentity)),
        `Setting git's identity in ${name}`,
      ).catch((error: unknown) =>
        this.log(`vercel: ${name} keeps the image's git identity: ${String(error)}`),
      );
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

  /** The sandbox name of a runner record (lower case, as Vercel's names are). */
  nameFor(recordId: string): string {
    return `ch-${recordId}`.toLowerCase();
  }

  /** Wait (a minute at most, and never past `until`) for the sandbox's run to start. */
  private async untilRunning(name: string, until = Number.POSITIVE_INFINITY): Promise<void> {
    for (let i = 0; i < 60 && this.now() < until; i++) {
      const box = await this.box(name);
      if (box?.status === "running") return;
      if (!box || box.status === "failed" || box.status === "aborted") break;
      await this.sleep(1000);
    }
    throw new Error(`The sandbox ${name} didn't start running`);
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
      scrub: (text) => this.scrub(text),
      // The previous link goes first, confirmed gone (`LinkOpener`, review of C7, M8).
      open: () => this.opener.open(name, command, args),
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

  /**
   * The whole policy, replaced (C8): saved and applied to the running session, or the running
   * session only. The rules' values are held for scrubbing before anything is sent.
   */
  async setPolicy(name: string, policy: CloudProxyPolicy, opts: { save: boolean }) {
    this.holdSecrets(policySecrets(policy));
    const box = opts.save ? await this.box(name) : await this.running(name);
    if (!box) throw new Error(`No Vercel sandbox named ${name}`);
    await this.within(
      box.updatePolicy(vercelPolicy(policy), opts),
      `Updating ${name}'s network policy`,
    );
  }

  /** Snapshot storage of these sandboxes and of the runner images (review of C7, I3). */
  storage(sandboxes: string[]): Promise<CloudStoredSnapshot[]> {
    return this.call((c) => vercelStorage(c, sandboxes, this.opts.snapshots(ID).list()));
  }

  /** Transfer's rate on the team's plan (review of C7, M6). */
  transferGbUsd(region: string | null): number {
    return vercelTransferGbUsd(this.plans.effective(), region);
  }

  /** The team's plan for the backend's card: read, stated, or neither (`CloudAccountPlan`). */
  plan(): CloudAccountPlan {
    return this.plans.view();
  }

  async probe(name: string, request: CloudProbe): Promise<number | null> {
    const box = await this.running(name);
    return this.within(runProbe(box, request, AbortSignal.timeout(45_000)), `Probing from ${name}`);
  }

  /** A preview's token gate listens on the VM's address, where Vercel's router reaches it (C9). */
  readonly publicListen = "all" as const;
  private readonly ports = { box: (n: string) => this.box(n), within: this.within.bind(this) };
  openPort(name: string, port: number) {
    return openVercelPort(this.ports, name, port);
  }
  closePort(name: string, port: number) {
    return closeVercelPort(this.ports, name, port);
  }

  /** The runner command's output (its id from the link book), scrubbed. */
  async *runnerLog(name: string, signal: AbortSignal): AsyncIterable<string> {
    const id = this.links.runner(name);
    if (!id) return;
    yield* this.logs(name, id, signal);
  }
}
