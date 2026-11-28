import {
  type BackendStatus,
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
import { listRunnerRecords } from "../../events/runner-projection";
import type { ExecutionBackend } from "../../execution/backend";
import { deletedMessage, keptOutcome } from "../../execution/clone-check";
import {
  DEFAULT_SANDBOX_LIMITS,
  type SandboxHub,
  SandboxService,
  type SandboxServiceDeps,
} from "../../execution/sandboxes";
import { errorMessage } from "../../services/errors";
import type { SecretStore } from "../../services/secrets";
import { CloudSandboxes } from "./cloud-sandboxes";
import { HardenSandboxesConfig } from "./config";
import { BackendReadiness } from "./readiness";
import { loadCloudBackends } from "./registry";
import { HardenSandboxesStore } from "./settings-store";

/** What `hardenSandboxes` takes: upstream's deps, the server's home and its keychain. */
export interface HardenSandboxesDeps extends SandboxServiceDeps {
  /** The server's home: the settings file, and the fake backend's sandboxes' disks. */
  hardenHome: string;
  /** The keychain, where the cloud backends' credentials are kept. */
  hardenSecrets: SecretStore;
}

/** What the fork keeps beside upstream's service for the Sandboxes page. */
interface HardenParts {
  cloud: CloudSandboxes;
  config: HardenSandboxesConfig;
  readiness: BackendReadiness;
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
  /** Upstream's deps, kept here: they are private to its class. */
  private readonly hardenDeps: SandboxServiceDeps;

  constructor(deps: SandboxServiceDeps, parts: HardenParts) {
    super(deps);
    this.hardenDeps = deps;
    this.cloud = parts.cloud;
    this.config = parts.config;
    this.readiness = parts.readiness;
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

  /** A line in the server's log (names only: never a credential). */
  note(message: string): void {
    this.hardenDeps.log?.(message);
  }

  /** Upstream's Docker status: its detect, unchanged (cached 30 s unless `refresh`). */
  async hardenDockerStatus(opts: { refresh?: boolean } = {}): Promise<BackendStatus | undefined> {
    return (await super.statuses(undefined, opts)).find((s) => s.backend === "docker");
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

  override assertStartable(
    role: Role,
    project: Project | null,
    provider: ProviderInfo | undefined,
  ): void {
    if (this.inCloud(role, project)) this.cloud.assertStartable(project, provider);
    else super.assertStartable(role, project, provider);
  }

  override wants(
    session: Session,
    project: Project | null,
    opts: { fork?: boolean } = {},
  ): boolean {
    if (this.inCloud(session.role, project)) return !session.runnerId && !opts.fork;
    return super.wants(session, project, opts);
  }

  override place(
    session: Session,
    project: Project,
    home: Pick<ProviderInfo, "capabilities"> | undefined,
  ): Promise<string> {
    const backend = project.execution.backend;
    if (isCloudBackendId(backend)) return this.cloud.place(session, project, home, backend);
    return super.place(session, project, home);
  }

  override reattach(): Promise<void> {
    const upstream = super.reattach();
    const cloud = this.cloud
      .reattach()
      .catch((error: unknown) =>
        this.hardenDeps.log?.(`sandboxes: cloud reattach failed: ${errorMessage(error)}`),
      );
    this.reattached = Promise.all([upstream, cloud]).then(() => undefined);
    return this.reattached;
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
  const { hardenHome, hardenSecrets, ...upstream } = deps;
  const config = new HardenSandboxesConfig(
    new HardenSandboxesStore(hardenHome, deps.log),
    hardenSecrets,
  );
  const readiness = new BackendReadiness({ config });
  const backends = loadCloudBackends({
    fake: deps.fake,
    home: hardenHome,
    log: deps.log,
    env: config.env(),
    settings: (driver) => config.settings(driver),
  });
  const cloud = new CloudSandboxes({
    db: deps.db,
    hub: deps.hub,
    backends,
    readiness,
    fake: deps.fake,
    limits: deps.limits,
    connectTimeoutMs: deps.connectTimeoutMs,
    log: deps.log,
  });
  return new HardenSandboxService(upstream, { cloud, config, readiness });
}
