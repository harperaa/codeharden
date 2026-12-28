import { PassThrough } from "node:stream";
import {
  type BackendStatus,
  BackendStatusCode,
  type CloudBackendId,
  type CloudBackendSettings,
  type CloudBackendStatus,
  type CloudNetworkPolicy,
  type CloudSandboxSummary,
  CODEDEN_VERSION,
  HARDEN_APP_SLUG,
  HARDEN_SANDBOX_PRICES,
  type HardenSandboxRef,
  hardenSandboxPrice,
  hardenSandboxRefFor,
  hourlyEstimateUsd,
  NO_NETWORK,
  type SandboxRef,
  type SandboxSize,
  type SandboxSpec,
  type SandboxSummary,
} from "@codeden/contracts";
import { BackendError, type ExecutionBackend } from "../../execution/backend";
import type { ExecLinkConfig, LinkProcess } from "../../runner/transport-exec";
import type { CreatedBook } from "./created-book";
import type { CloudSandboxDriver } from "./driver";
import { type DeadlineTimer, deadlineDriver, hardenDeadlineTimer } from "./driver-deadline";
import { readGitIdentity } from "./git-identity";
import { PrepareTracker } from "./prepare-tracker";

/** Labels every cloud sandbox gets, so this install finds its sandboxes again. */
export const SANDBOX_LABELS = {
  /** This install's id (`<home>/install-id`, as on Docker): the sweep stops only its own. */
  install: `${HARDEN_APP_SLUG}.install`,
  record: `${HARDEN_APP_SLUG}.record`,
  session: `${HARDEN_APP_SLUG}.session`,
  project: `${HARDEN_APP_SLUG}.project`,
  version: `${HARDEN_APP_SLUG}.version`,
} as const;

/**
 * The project label of the Sandboxes page's sign-in test's throwaway sandbox: no project of this
 * install has it, and the sweep removes such a sandbox it finds (review fixes 2, F7).
 */
export const SIGN_IN_TEST_PROJECT = "sign-in-check";

/**
 * The command names inside a sandbox: the runner bundle's own, as in upstream's Docker image
 * (`execution/docker/args.ts`). The sandbox's image is made from this build's bundle.
 */
export const SANDBOX_CLI = "codeden";
export const SANDBOX_RUNNER = `${SANDBOX_CLI}-runner`;

/** The smallest size that fits `cpus` and `memoryMb`, else the largest the backend offers. */
export function sizeFor(sizes: SandboxSize[], cpus: number, memoryMb: number): SandboxSize {
  const fits = sizes.find((s) => s.vcpus >= cpus && s.memoryMb >= memoryMb);
  const largest = sizes.at(-1);
  const size = fits ?? largest;
  if (!size) throw new BackendError("The backend offers no sandbox size");
  return size;
}

/** A cloud status as upstream's `BackendStatus`: a code upstream doesn't know is `detect_failed`. */
export function asBackendStatus(status: CloudBackendStatus): BackendStatus {
  const known = BackendStatusCode.safeParse(status.code);
  return { ...status, code: known.success ? known.data : "detect_failed" };
}

/** A link that is never made: it ends at once, its log saying why (a guard refused it). */
function refusedLink(reason: string): LinkProcess {
  const stdout = new PassThrough();
  stdout.end();
  const stderr = new PassThrough();
  stderr.end(`${reason}\n`);
  return {
    stdin: new PassThrough(),
    stdout,
    stderr,
    kill: () => undefined,
    onExit: (listener) => queueMicrotask(() => listener(null)),
  };
}

/** A cloud sandbox's state in upstream's terms (`SandboxState`); null when it is gone. */
function sandboxState(summary: CloudSandboxSummary | null): SandboxSummary["state"] | null {
  if (!summary || summary.state === "gone") return null;
  if (summary.state === "running") return "running";
  if (summary.state === "stopped" || summary.state === "failed") return "exited";
  return "other";
}

/**
 * Upstream's `ExecutionBackend`, unchanged, over a `CloudSandboxDriver` (design §3): a sandbox
 * is made with `create`, and the whole runner is started in it with `start`; the link is the
 * runner-link command run through the driver's `exec`. Generic: nothing here names a provider.
 */
export class CloudExecutionBackend implements ExecutionBackend {
  readonly id: CloudBackendId;
  /** The driver, with a deadline on every provider call (`driver-deadline.ts`, F4). */
  readonly driver: CloudSandboxDriver;
  /** Its runner image's preparation, for the Sandboxes page. */
  readonly preparation: PrepareTracker;

  constructor(
    driver: CloudSandboxDriver,
    private readonly opts: {
      fake: boolean;
      /** This install's id, labelled on every sandbox it makes. */
      installId?: string;
      log?: (message: string) => void;
      /** The backend's settings from the Sandboxes page (region and size of new sandboxes). */
      settings?: () => Pick<CloudBackendSettings, "region" | "sizeId">;
      /** How the per-call deadlines wait (tests give their own clock); real timers by default. */
      timer?: DeadlineTimer;
      /**
       * The sandboxes this install made (review of C7, I2, M7): labels count only with it. Left
       * out (some unit tests), the install label alone decides, as before.
       */
      created?: CreatedBook;
    },
  ) {
    this.id = driver.id;
    this.driver = deadlineDriver(driver, opts.timer ?? hardenDeadlineTimer());
    this.preparation = new PrepareTracker(driver.id);
  }

  /**
   * The size and region of a new sandbox: the ones chosen on the Sandboxes page when the
   * backend still offers them, else the smallest size that fits and the provider's region.
   */
  placement(cpus: number, memoryMb: number): { size: SandboxSize; region: string | null } {
    const { sizes, regions } = this.driver.capabilities();
    const chosen = this.opts.settings?.();
    const size = sizes.find((s) => s.id === chosen?.sizeId) ?? sizeFor(sizes, cpus, memoryMb);
    const region = regions.some((r) => r.id === chosen?.region) ? (chosen?.region ?? null) : null;
    return { size, region };
  }

  /** The driver's status; a backend without a full-duplex link is never offered. */
  async cloudStatus(): Promise<CloudBackendStatus> {
    const status = await this.driver.test();
    if (status.available && !this.driver.capabilities().stdioLink) {
      return {
        ...status,
        available: false,
        code: "detect_failed",
        reason: "This backend can't hold a link open to a sandbox's runner",
      };
    }
    return status;
  }

  async detect(): Promise<BackendStatus> {
    return asBackendStatus(await this.cloudStatus());
  }

  /**
   * Make (or find ready) the runner image for this build; its progress shows on the Sandboxes
   * page (`preparation`), whoever asked for it.
   */
  prepare(onProgress?: (line: string) => void): Promise<{ image: string }> {
    const since = Date.now();
    const book = this.bookBuilder;
    return this.preparation.run((line) =>
      this.driver.prepare(
        (text) => {
          line(text);
          onProgress?.(text);
        },
        book ? { beforeRemove: (name) => book(name, since) } : undefined,
      ),
    );
  }

  /**
   * Books a runner image builder's run before it is removed (set with the lifecycle, which owns
   * booking; review of C7, M5): a preparation bills a short run like any sandbox.
   */
  bookBuilder: ((name: string, since: number) => Promise<void>) | null = null;

  /**
   * The runner's command line in a sandbox: its home there and this backend's id. Under the
   * Fake provider it runs the Fake provider only (`--fake --no-builtin`); otherwise it loads the
   * built-in adapters, which the image carries.
   */
  runnerCommand(name: string, fake: boolean): string[] {
    const home = this.driver.runnerHome(name);
    return [
      SANDBOX_RUNNER,
      "--home",
      home,
      "--backend",
      this.id,
      ...(fake ? ["--fake", "--no-builtin"] : []),
    ];
  }

  /**
   * Make the sandbox and start its runner. `extra.network` is its outbound network (§9.3), for a
   * backend that enforces one; left out, the sandbox gets none (it fails closed).
   */
  async provision(
    spec: SandboxSpec,
    extra?: { network?: CloudNetworkPolicy },
  ): Promise<SandboxRef> {
    const { size, region } = this.placement(spec.cpus, spec.memoryMb);
    // Its name is booked before the provider is asked, so a create that fails or outlives its
    // deadline can still be found and removed (`CloudSandboxes.make` reclaims it, the sweep too).
    const planned = this.driver.nameFor?.(spec.recordId);
    if (planned) this.created?.add(planned);
    const { name } = await this.driver.create({
      recordId: spec.recordId,
      sessionId: spec.sessionId,
      projectId: spec.projectId,
      image: spec.image,
      size,
      region,
      labels: {
        ...(this.opts.installId ? { [SANDBOX_LABELS.install]: this.opts.installId } : {}),
        [SANDBOX_LABELS.record]: spec.recordId,
        [SANDBOX_LABELS.session]: spec.sessionId,
        [SANDBOX_LABELS.project]: spec.projectId,
        [SANDBOX_LABELS.version]: CODEDEN_VERSION,
      },
      fake: spec.fake,
      network: extra?.network ?? NO_NETWORK,
      // Commits in it carry the person's git identity, as in a Docker container (C7's report).
      gitIdentity: await readGitIdentity(),
    });
    if (!planned) this.created?.add(name);
    try {
      await this.driver.start(name, this.runnerCommand(name, spec.fake));
    } catch (error) {
      await this.driver.remove(name).catch(() => undefined);
      throw error;
    }
    this.opts.log?.(`${this.id}: started ${name} for session ${spec.sessionId}`);
    return hardenSandboxRefFor(this.id, name);
  }

  /** The cloud member of a `SandboxRef`; a Docker one is refused (it isn't this backend's). */
  private ref(ref: SandboxRef): HardenSandboxRef {
    if (ref.backend !== this.id) {
      throw new BackendError(`${ref.container} isn't a sandbox of this backend`);
    }
    return ref as HardenSandboxRef;
  }

  openLink(ref: SandboxRef): ExecLinkConfig {
    const { container: name } = this.ref(ref);
    const home = this.driver.runnerHome(name);
    return {
      kind: "exec",
      start: () => {
        // Asked at every (re)connect, so a sandbox that must stop is never linked again.
        const refused = this.linkRefused(name);
        if (refused) return refusedLink(refused);
        return this.driver.exec(name, [SANDBOX_CLI, "runner-link", "--home", home]);
      },
    };
  }

  async state(ref: SandboxRef): Promise<SandboxSummary["state"] | null> {
    return sandboxState(await this.driver.get(this.ref(ref).container));
  }

  /**
   * Asked before a sandbox is resumed or linked (final review, I-B and C9's ports): a refusal
   * throws, and nothing is resumed or linked. Each piece that must hold a sandbox back adds its
   * own: a sandbox that must stop refuses both; a public link's port that couldn't be closed is
   * closed before the resume.
   */
  readonly guards: {
    /** Runs before every resume; throws to refuse it. */
    beforeResume: Array<(name: string) => Promise<void>>;
    /** Why a link to the sandbox may not be made now, or null. */
    linkRefusal: Array<(name: string) => string | null>;
  } = { beforeResume: [], linkRefusal: [] };

  /** The first guard's reason a link to `name` may not be made now, or null. */
  linkRefused(name: string): string | null {
    for (const refusal of this.guards.linkRefusal) {
      const why = refusal(name);
      if (why) return why;
    }
    return null;
  }

  /** Resume a stopped sandbox, then start its runner again: a resume brings back no process. */
  async start(ref: SandboxRef): Promise<void> {
    const { container: name } = this.ref(ref);
    const refused = this.linkRefused(name);
    if (refused) throw new BackendError(refused);
    for (const guard of this.guards.beforeResume) await guard(name);
    await this.driver.resume(name);
    await this.driver.start(name, this.runnerCommand(name, this.opts.fake));
  }

  async stop(ref: SandboxRef): Promise<void> {
    await this.driver.stop(this.ref(ref).container);
  }

  async remove(ref: SandboxRef): Promise<void> {
    const { container: name } = this.ref(ref);
    await this.driver.remove(name);
    // An abandoned name stays booked: its create may still finish after this, and the sweep
    // removes whatever shows up by it.
    if (!this.created?.isAbandoned(name)) this.created?.delete(name);
    this.opts.log?.(`${this.id}: removed ${name}`);
  }

  /** The sandboxes this install made, when the server keeps the book. */
  get created(): CreatedBook | undefined {
    return this.opts.created;
  }

  /**
   * This install's sandboxes: only those whose install label is this install's id, whatever
   * the driver's `list` returns (design §10.1). Everything generic (the lifecycle, the sweep, the
   * Sandboxes page) lists through this, never through `driver.list`, so a driver that filters
   * badly can't make another install's sandbox, or an unlabelled one, this install's to stop,
   * delete or bill. Without an install id nothing is this install's.
   */
  async listOwn(): Promise<CloudSandboxSummary[]> {
    const mine = this.opts.installId;
    if (!mine) return [];
    const labelled = (await this.driver.list()).filter((s) => s.installId === mine);
    const book = this.opts.created;
    if (!book) return labelled;
    // A label is a tag anyone with the provider's project can set: only together with the
    // server's own book of what it made (review of C7, M7), or the server's own runner records;
    // while the book is suspect (unreadable once), every labelled one (final review, minor 7).
    const names = labelled.map((s) => s.name);
    book.adoptOnce(names);
    book.reconcile(names, this.recordedNames?.() ?? []);
    return labelled.filter((s) => book.owns(s.name));
  }

  /**
   * The sandbox names the server's own runner records hold on this backend (set with the
   * lifecycle): only this server makes records, so they are this install's whatever the book says.
   */
  recordedNames: (() => string[]) | null = null;

  /**
   * The most an hour of a sandbox of `size` can cost in `region` (every vCPU busy, plus its
   * memory): the price table's, else the driver's own estimate, else (review fixes 2, F3) the
   * highest of those for any region the backend has, so a run whose region isn't known is still
   * bounded. Null only when neither the table nor the driver can say for any region.
   */
  hourlyUpperUsd(size: Pick<SandboxSize, "vcpus" | "memoryMb">, region: string | null) {
    const exact = this.hourlyFor(size, region);
    if (exact !== null) return exact;
    const regions = [
      ...this.driver.capabilities().regions.map((r) => r.id),
      ...HARDEN_SANDBOX_PRICES.filter((p) => p.backend === this.id).flatMap((p) => p.regions ?? []),
    ];
    const all = regions.map((r) => this.hourlyFor(size, r)).filter((n): n is number => n !== null);
    return all.length > 0 ? Math.max(...all) : null;
  }

  private hourlyFor(size: Pick<SandboxSize, "vcpus" | "memoryMb">, region: string | null) {
    const full = { ...size, id: "-", label: "-" };
    const price = hardenSandboxPrice(this.id, region);
    if (price) return hourlyEstimateUsd(full, price);
    const own = this.driver.hourlyEstimateUsd?.(full, region);
    return typeof own === "number" && Number.isFinite(own) && own >= 0 ? own : null;
  }

  async list(): Promise<SandboxSummary[]> {
    const sandboxes = await this.listOwn();
    return sandboxes.map((s) => ({
      container: s.name,
      volume: hardenSandboxRefFor(this.id, s.name).volume,
      sessionId: s.sessionId,
      projectId: s.projectId,
      recordId: s.recordId,
      version: s.version,
      state: sandboxState(s) ?? "other",
    }));
  }
}
