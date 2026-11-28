import {
  type BackendStatus,
  isCloudBackendId,
  type Project,
  type ProjectExecutionBackend,
  type ProviderInfo,
  type Role,
  type Session,
  type WorktreeCleanupOutcome,
} from "@codeden/contracts";
import { SandboxService, type SandboxServiceDeps } from "../../execution/sandboxes";
import { errorMessage } from "../../services/errors";
import { CloudSandboxes } from "./cloud-sandboxes";
import { loadCloudBackends } from "./registry";

/** What `hardenSandboxes` takes: upstream's deps, and where the server keeps its home. */
export interface HardenSandboxesDeps extends SandboxServiceDeps {
  /** The server's home (the fake backend keeps its sandboxes' disks under it). */
  hardenHome: string;
}

/**
 * Upstream's `SandboxService` with the fork's cloud backends beside Docker
 * (`docs/codeharden-cloud-sandboxes.md` §2, §3). Upstream's class is extended, not edited:
 * every method passes local and Docker projects (and their runners) to upstream untouched, and
 * hands a project or a runner record on a cloud backend to `CloudSandboxes`.
 */
export class HardenSandboxService extends SandboxService {
  constructor(
    deps: SandboxServiceDeps,
    readonly cloud: CloudSandboxes,
  ) {
    super(deps);
    this.hardenLog = deps.log;
  }

  /** Upstream's log, kept here: upstream's deps are private to its class. */
  private readonly hardenLog?: (message: string) => void;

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
        this.hardenLog?.(`sandboxes: cloud reattach failed: ${errorMessage(error)}`),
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
}

/**
 * The server's sandboxes: upstream's service with the cloud backends this server can drive
 * (the fake one only with the Fake provider on). The one call site in `server.ts`.
 */
export function hardenSandboxes(deps: HardenSandboxesDeps): HardenSandboxService {
  const { hardenHome, ...upstream } = deps;
  const backends = loadCloudBackends({ fake: deps.fake, home: hardenHome, log: deps.log });
  const cloud = new CloudSandboxes({
    db: deps.db,
    hub: deps.hub,
    backends,
    fake: deps.fake,
    limits: deps.limits,
    connectTimeoutMs: deps.connectTimeoutMs,
    log: deps.log,
  });
  return new HardenSandboxService(upstream, cloud);
}
