import {
  type BackendStatus,
  type CloudBackendId,
  hardenSignInSpec,
  isCloudBackendId,
  type Project,
  type ProjectExecutionBackend,
  type ProviderInfo,
  type Role,
  type RunnerRecord,
  type SandboxRef,
  type Session,
  type WorktreeCleanupOutcome,
} from "@codeden/contracts";
import { eq } from "drizzle-orm";
import { sessions } from "../../db/schema";
import { findRunnerByRunnerId, listRunnerRecords } from "../../events/runner-projection";
import { BackendError, type ExecutionBackend } from "../../execution/backend";
import { deletedMessage, keptOutcome } from "../../execution/clone-check";
import { installId } from "../../execution/docker/backend";
import {
  DEFAULT_SANDBOX_LIMITS,
  type SandboxHub,
  SandboxService,
  type SandboxServiceDeps,
} from "../../execution/sandboxes";
import { errorMessage } from "../../services/errors";
import type { SecretStore } from "../../services/secrets";
import { hardenKeychainFor } from "../keychain-namespace";
import { CloudExecutionBackend } from "./backend";
import { SandboxCapacity } from "./capacity";
import { CloudSandboxes } from "./cloud-sandboxes";
import { ComputeLedger, registerComputeLedger } from "./compute";
import { HardenSandboxesConfig } from "./config";
import type { HardenHandoffs } from "./handoff/handoff";
import type { ProxyKeys } from "./injection/keys";
import type { PolicyLanes } from "./injection/lanes";
import type { RefWatch } from "./injection/ref-watch";
import { ComputeLedgerDb } from "./ledger-db";
import type { MustStopBook } from "./must-stop";
import type { RepoProtectionReader } from "./protection";
import type { PublicLinks } from "./public-links";
import { BackendReadiness } from "./readiness";
import { loadCloudBackends } from "./registry";
import type { SecurityHolds } from "./security-holds";
import { HardenSessionPlacements } from "./session-placements";
import { HardenSandboxesStore } from "./settings-store";
import { assertSignedIn, ProviderSignIn, signedIn } from "./sign-in/credentials";
import type { CredentialDelivery } from "./sign-in/delivery";
import { HardenSignInStore } from "./sign-in/store";
import { forkDeliversSignIn } from "./sign-in-delivered";
import { SpendingCaps } from "./spend";
import { routeCloudPower, shareReattached, upstreamHubView, upstreamTarget } from "./upstream-view";

/** What `hardenSandboxes` takes: upstream's deps, the server's home and its keychain. */
export interface HardenSandboxesDeps extends SandboxServiceDeps {
  /** The server's home: the settings file, and the fake backend's sandboxes' disks. */
  hardenHome: string;
  /** The keychain, where the cloud backends' credentials are kept. */
  hardenSecrets: SecretStore;
  /**
   * Upstream's Box backend (upstream 0.8 and later). CodeHarden doesn't offer it: it is taken
   * here and never passed on, so upstream's service runs as on a copy without Box (no Box
   * status, placement, pools or transfers). Box runs agent sessions on a third-party service
   * with credentials delegated to it; the fork's own cloud sandboxes cover that with their own
   * gates (`docs/codeharden-cloud-sandboxes.md`). Upstream's Box code stays as it is, so later
   * syncs merge cleanly.
   */
  box?: ExecutionBackend;
}

/** What the fork keeps beside upstream's service for the Sandboxes page and the picker. */
interface HardenParts {
  home: string;
  cloud: CloudSandboxes;
  config: HardenSandboxesConfig;
  readiness: BackendReadiness;
  placements: HardenSessionPlacements;
  ledger: ComputeLedger;
  caps: SpendingCaps;
  capacity: SandboxCapacity;
  signIn: ProviderSignIn;
}

/**
 * Upstream's `SandboxService` with the fork's cloud backends beside Docker
 * (`docs/codeharden-cloud-sandboxes.md` §2, §3). Upstream's class is extended, not edited:
 * every method passes local and Docker projects (and their runners) to upstream untouched, and
 * hands a project or a runner record on a cloud backend to `CloudSandboxes`.
 */
export class HardenSandboxService extends SandboxService {
  readonly cloud: CloudSandboxes;
  readonly config: HardenSandboxesConfig;
  readonly readiness: BackendReadiness;
  /** The place each session chose with the "Runs on" picker (§8). */
  readonly placements: HardenSessionPlacements;
  /** The compute ledger (`<home>/harden-sandboxes.db`, §10.3). */
  readonly ledger: ComputeLedger;
  /** The monthly spending caps (§14, question 3). */
  readonly caps: SpendingCaps;
  /** The concurrency caps (§10.1). */
  readonly capacity: SandboxCapacity;
  /** Provider credentials for sandboxes (§9.2, C6). */
  readonly signIn: ProviderSignIn;
  /** Sends each sandbox's runner its sign-in on every link (set when the lifecycle starts). */
  delivery: CredentialDelivery | null = null;
  /** Each GitHub project's default branch protection (§9.5; set when the lifecycle starts). */
  protection: RepoProtectionReader | null = null;
  /** The sandboxes' policies and the credentials at the provider's proxy (C8; with the lifecycle). */
  injection: {
    lanes: PolicyLanes;
    keys: ProxyKeys;
    /** Sandboxes that must stop until their stop is confirmed (final review, I-B). */
    mustStop: MustStopBook;
    /** The refs read around each push window (final review, I-A; F2). */
    refs: RefWatch;
  } | null = null;
  /**
   * Sessions held by a security notice about their sandbox's push (F1): refused everywhere until
   * a person lifts the hold on this computer. Set when the lifecycle starts.
   */
  holds: SecurityHolds | null = null;
  /** Public preview links (C9) and handoffs (C10); set when the lifecycle starts. */
  publicLinks: PublicLinks | null = null;
  handoffs: HardenHandoffs | null = null;
  /** The server's home, where the fork's small files are. */
  readonly home: string;
  /** Upstream's deps, kept here: they are private to its class. */
  private readonly hardenDeps: SandboxServiceDeps;

  /**
   * Settles once the sandboxes from before a server restart are linked again: upstream's and the
   * cloud backends' (`reattach`). `reattached` answers it (`shareReattached`), so the lifecycle's
   * first sweep and every other caller wait for both.
   */
  private relinked: Promise<void> | undefined;
  /**
   * How a cloud sandbox is woken and stopped when upstream's code asks (`power`): through the
   * lifecycle's gates once it has started (set there), else directly.
   */
  cloudPower: {
    wake(sessionId: string): Promise<void> | undefined;
    stop(backend: CloudExecutionBackend, record: RunnerRecord, session: Session): Promise<void>;
  } | null = null;

  constructor(deps: SandboxServiceDeps, parts: HardenParts) {
    // Upstream sees a hub in which the cloud sandboxes' runners are the fork's (`upstream-view.ts`).
    super({ ...deps, hub: upstreamHubView(deps.hub, deps.db) });
    this.hardenDeps = deps;
    this.home = parts.home;
    this.cloud = parts.cloud;
    this.config = parts.config;
    this.readiness = parts.readiness;
    this.placements = parts.placements;
    this.ledger = parts.ledger;
    this.caps = parts.caps;
    this.capacity = parts.capacity;
    this.signIn = parts.signIn;
    shareReattached(this, () => this.relinked);
    routeCloudPower(
      this,
      (session) => this.recordFor(session),
      (session, record, wake) => this.powerCloud(session, record, wake),
    );
  }

  /**
   * Whether the fork delivers this session's provider sign-in to its runner itself, so upstream's
   * launcher needs no credential of its own for it (`sign-in-delivered.ts`).
   */
  hardenDeliversSignIn(session: Session): boolean {
    return forkDeliversSignIn(this.recordFor(session), session.provider);
  }

  /** Wake or stop a session's cloud sandbox (upstream's `power` for a cloud record). */
  private async powerCloud(session: Session, record: RunnerRecord, wake: boolean): Promise<void> {
    const backend = await this.cloud.backend(record.backend as CloudBackendId);
    if (!backend || !record.sandboxRef || record.sessionId !== session.id) {
      throw new BackendError("No owned runner available");
    }
    if (wake) {
      if (this.hub.client(record.id)?.status.state === "connected") return;
      if (this.cloudPower) await this.cloudPower.wake(session.id);
      else await this.cloud.relink(backend, record);
      return;
    }
    if (this.cloudPower) await this.cloudPower.stop(backend, record, session);
    else await this.cloud.stopRecord(backend, record);
  }

  /** The server's database (the lifecycle's hooks find this service by it). */
  get db(): SandboxServiceDeps["db"] {
    return this.hardenDeps.db;
  }

  /** Sandboxes' runners load the Fake provider (development and tests). */
  get fake(): boolean {
    return this.hardenDeps.fake;
  }

  /** The CPU and memory a new sandbox is sized for (upstream's limits). */
  get sandboxLimits(): { cpus: number; memoryMb: number } {
    return this.hardenDeps.limits ?? DEFAULT_SANDBOX_LIMITS;
  }

  /**
   * The project as the session sees it: its backend is the one the session chose with the
   * picker, when it chose one. Upstream's rules then run unchanged for that place.
   */
  effective<P extends Project | null>(session: Pick<Session, "id">, project: P): P {
    const chosen = this.placements.get(session.id);
    if (!project || !chosen || chosen === project.execution.backend) return project;
    return { ...project, execution: { ...project.execution, backend: chosen } };
  }

  /** Upstream's Docker backend, when this copy can drive it. */
  get docker(): ExecutionBackend | undefined {
    return this.hardenDeps.docker;
  }

  /** The CPU and memory every Docker container gets (upstream's fixed limits). */
  get dockerLimits(): { cpus: number; memoryMb: number } {
    return this.hardenDeps.limits ?? DEFAULT_SANDBOX_LIMITS;
  }

  /** The hub the sandboxes' runners are in. */
  get hub(): SandboxHub {
    return this.hardenDeps.hub;
  }

  /** Every runner record, deleted ones included (the page matches sandboxes to sessions). */
  records(): RunnerRecord[] {
    return listRunnerRecords(this.hardenDeps.db);
  }

  /** A session's status as stored now; undefined when there is no such session. */
  sessionStatus(sessionId: string): Session["status"] | undefined {
    return this.hardenDeps.db
      .select({ status: sessions.status })
      .from(sessions)
      .where(eq(sessions.id, sessionId))
      .get()?.status as Session["status"] | undefined;
  }

  /** The runner record of a journal id, deleted ones included. */
  runnerRecord(runnerId: string): RunnerRecord | undefined {
    return findRunnerByRunnerId(this.hardenDeps.db, runnerId);
  }

  /** A line in the server's log (names only: never a credential). */
  note(message: string): void {
    this.hardenDeps.log?.(message);
  }

  /**
   * Upstream's Docker status: its detect, unchanged (cached 30 s unless `refresh`); for a
   * project, also whether it may use it (a GitHub project).
   */
  async hardenDockerStatus(
    opts: { refresh?: boolean; project?: Project } = {},
  ): Promise<BackendStatus | undefined> {
    const { project, ...rest } = opts;
    return (await super.statuses(project, rest)).find((s) => s.backend === "docker");
  }

  override async statuses(
    project?: Project,
    opts: { refresh?: boolean } = {},
  ): Promise<BackendStatus[]> {
    const [upstream, cloud] = await Promise.all([
      super.statuses(project, opts),
      this.cloud.statuses(project),
    ]);
    return [...upstream, ...cloud];
  }

  override async assertUsable(project: Project, backend: ProjectExecutionBackend): Promise<void> {
    if (isCloudBackendId(backend)) return this.cloud.assertUsable(project, backend);
    return super.assertUsable(project, backend);
  }

  /** Whether a session of `role` in `project` would run in a cloud sandbox. */
  private inCloud(role: Role, project: Project | null): project is Project {
    return role === "agent" && !!project && isCloudBackendId(project.execution.backend);
  }

  /**
   * Upstream's start rules, with the fork's sign-in rule in place of upstream's "needs no
   * credentials" refusal (C6): a provider runs in a sandbox, Docker's or a cloud backend's, when
   * it needs no sign-in or one is stored for sandboxes.
   */
  override assertStartable(
    role: Role,
    project: Project | null,
    provider: ProviderInfo | undefined,
  ): void {
    const backend = project?.execution.backend;
    if (this.inCloud(role, project)) {
      this.cloud.assertStartable(project, provider);
    } else if (
      role === "agent" &&
      backend === "docker" &&
      provider &&
      hardenSignInSpec(provider.id)
    ) {
      assertSignedIn(this.signIn, provider.id, provider);
      super.assertStartable(role, project, signedIn(provider));
    } else {
      super.assertStartable(role, project, provider);
    }
  }

  override wants(
    session: Session,
    project: Project | null,
    opts: { fork?: boolean } = {},
  ): boolean {
    const placed = this.effective(session, project);
    if (this.inCloud(session.role, placed)) return !session.runnerId && !opts.fork;
    return super.wants(session, placed, opts);
  }

  override place(
    session: Session,
    // A project, or (from upstream 0.10, for a session without one under "remote only") null.
    project: Parameters<SandboxService["place"]>[1],
    home: Pick<ProviderInfo, "capabilities"> | undefined,
  ): Promise<string> {
    const placed = project ? this.effective(session, project) : project;
    const backend = placed?.execution.backend;
    if (placed && backend && isCloudBackendId(backend)) {
      return this.cloud.place(session, placed, home, backend);
    }
    // A provider the sign-in table knows follows the fork's rule in Docker; any other, upstream's.
    // Upstream decides where it goes ("remote only" can send a session to Docker whatever its
    // project says).
    if (upstreamTarget(this, placed) === "docker" && hardenSignInSpec(session.provider)) {
      assertSignedIn(this.signIn, session.provider);
      return super.place(session, placed, home && signedIn(home));
    }
    return super.place(session, placed, home);
  }

  override reattach(): Promise<void> {
    // The places of sessions that were deleted since are forgotten.
    const known = new Set(
      this.hardenDeps.db
        .select({ id: sessions.id })
        .from(sessions)
        .all()
        .map((row) => row.id),
    );
    this.placements.prune((id) => known.has(id));
    // `reattached` answers upstream's own promise until both are under way (`shareReattached`).
    this.relinked = undefined;
    const upstream = super.reattach();
    const cloud = this.cloud
      .reattach()
      .catch((error: unknown) =>
        this.hardenDeps.log?.(`sandboxes: cloud reattach failed: ${errorMessage(error)}`),
      );
    this.relinked = Promise.all([upstream, cloud]).then(() => undefined);
    return this.relinked;
  }

  override release(
    session: Session,
    opts: { force: boolean },
  ): Promise<WorktreeCleanupOutcome | null> {
    const record = this.recordFor(session);
    if (record && isCloudBackendId(record.backend)) {
      return this.cloud.release(session, record, opts);
    }
    return super.release(session, opts);
  }

  /**
   * Remove a sandbox no session can speak for (its runner record or its session is gone), with
   * upstream's archive rule: its clone can't be checked without one, so it is kept unless
   * `force`, and a forced removal says that anything unpushed went with it.
   */
  async removeUnowned(
    backend: Pick<ExecutionBackend, "remove">,
    ref: SandboxRef,
    record: RunnerRecord | undefined,
    opts: { force: boolean },
  ): Promise<WorktreeCleanupOutcome> {
    const check = {
      kind: "unknown" as const,
      reason: `${ref.container} has no session to check its clone with`,
    };
    if (!opts.force) return keptOutcome(check) ?? { status: "failed", message: check.reason };
    try {
      if (record) await this.hub.remove(record.id);
      // A cloud sandbox's last run is booked before it goes (usage unknown when unread).
      if (backend instanceof CloudExecutionBackend) {
        await this.cloud.finish(backend, ref.container, record, undefined, {
          stoppedOnPurpose: this.cloud.markedStopped(backend.id, ref.container) === true,
        });
        this.capacity.setRunning(backend.id, ref.container, false);
      }
      await backend.remove(ref);
    } catch (error) {
      return { status: "failed", message: errorMessage(error) };
    }
    if (record) await this.hub.remove(record.id, { deleted: true });
    this.hardenDeps.log?.(`sandboxes: removed ${ref.container}, which had no session`);
    return { status: "removed", message: deletedMessage(check) };
  }
}

/**
 * The server's sandboxes: upstream's service with the cloud backends this server can drive
 * (the fake one only with the Fake provider on), and their settings and credentials. The one
 * call site in `server.ts`.
 */
export function hardenSandboxes(deps: HardenSandboxesDeps): HardenSandboxService {
  // Upstream's Box backend is not passed on: CodeHarden doesn't offer it (`HardenSandboxesDeps.box`).
  const { hardenHome, hardenSecrets: keychain, box: _notOffered, ...upstream } = deps;
  // A home other than the installed app's keeps the fork's credentials apart from its entries.
  const hardenSecrets = hardenKeychainFor(keychain, hardenHome);
  const config = new HardenSandboxesConfig(
    new HardenSandboxesStore(hardenHome, deps.log),
    hardenSecrets,
  );
  const readiness = new BackendReadiness({ config });
  const placements = new HardenSessionPlacements(hardenHome, deps.log);
  const ledgerDb = new ComputeLedgerDb({
    home: hardenHome,
    log: deps.log,
  });
  const ledger = new ComputeLedger({
    db: ledgerDb,
    // The machine's, until the lifecycle gives it the usage settings' (`useTimezone`).
    timezone: () => Intl.DateTimeFormat().resolvedOptions().timeZone,
    now: () => Date.now(),
  });
  registerComputeLedger(deps.db, ledger);
  const caps = new SpendingCaps({ ledger, settings: (backend) => config.settings(backend.driver) });
  const capacity = new SandboxCapacity(() => Date.now());
  const signIn = new ProviderSignIn({
    secrets: hardenSecrets,
    store: new HardenSignInStore(hardenHome, deps.log),
    now: () => Date.now(),
    log: deps.log,
  });
  const backends = loadCloudBackends({
    fake: deps.fake,
    home: hardenHome,
    log: deps.log,
    env: config.env(),
    installId: installId(hardenHome),
    settings: (driver) => config.settings(driver),
    snapshots: (id) => ({
      list: () => config.store.snapshots(id),
      set: (list) => config.store.setSnapshots(id, list),
    }),
  });
  const cloud = new CloudSandboxes({
    db: deps.db,
    hub: deps.hub,
    backends,
    readiness,
    caps,
    capacity,
    signIn,
    settings: (backend) => config.settings(backend.driver),
    projectSettings: (projectId) => config.store.project(projectId),
    ledgerDb,
    fake: deps.fake,
    limits: deps.limits,
    connectTimeoutMs: deps.connectTimeoutMs,
    log: deps.log,
  });
  return new HardenSandboxService(upstream, {
    home: hardenHome,
    cloud,
    config,
    readiness,
    placements,
    ledger,
    caps,
    capacity,
    signIn,
  });
}
