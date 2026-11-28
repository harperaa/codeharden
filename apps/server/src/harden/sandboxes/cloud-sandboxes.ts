import { randomBytes } from "node:crypto";
import {
  type CloudBackendId,
  type CloudBackendSettings,
  CODEDEN_VERSION,
  hardenSandboxRefFor,
  isCloudBackendId,
  type Project,
  type ProviderInfo,
  type RunnerRecord,
  type SandboxRef,
  type Session,
  type WorktreeCleanupOutcome,
} from "@codeden/contracts";
import type { Db } from "../../db/client";
import { listRunnerRecords } from "../../events/runner-projection";
import { BackendError } from "../../execution/backend";
import { checkClone, deletedMessage, keptOutcome } from "../../execution/clone-check";
import {
  CREDENTIALS_UNAVAILABLE,
  DEFAULT_SANDBOX_LIMITS,
  type SandboxHub,
} from "../../execution/sandboxes";
import { errorMessage, ServiceError } from "../../services/errors";
import { asBackendStatus, type CloudExecutionBackend } from "./backend";
import type { SandboxCapacity } from "./capacity";
import type { ComputeLedgerDb } from "./ledger-db";
import type { BackendReadiness } from "./readiness";
import type { CloudBackends } from "./registry";
import type { SpendingCaps } from "./spend";

/** Why a project that isn't on GitHub can't run in a cloud sandbox. */
export const CLOUD_NOT_GITHUB =
  "Cloud sandboxes need a GitHub project: each sandbox clones the repository from GitHub";

/** What the cloud half of the sandboxes needs: upstream's deps, and the backends. */
export interface CloudSandboxesDeps {
  db: Db;
  hub: SandboxHub;
  backends: Promise<CloudBackends>;
  /** Whether each backend may be used: its settings, credentials and last check. */
  readiness: BackendReadiness;
  /** The monthly spending caps: no new sandbox starts past one. */
  caps: SpendingCaps;
  /** The concurrency caps: a start past one waits. */
  capacity: SandboxCapacity;
  /** A backend's settings (its concurrency cap). */
  settings: (backend: CloudExecutionBackend) => CloudBackendSettings;
  /** The compute ledger's file: the sandboxes the lifecycle stopped on purpose. */
  ledgerDb: ComputeLedgerDb;
  fake: boolean;
  limits?: { cpus: number; memoryMb: number };
  connectTimeoutMs?: number;
  log?: (message: string) => void;
}

/** Poll until `done` or the deadline; true when `done` came true. */
async function waitFor(done: () => boolean, ms: number): Promise<boolean> {
  const deadline = Date.now() + ms;
  while (!done()) {
    if (Date.now() >= deadline) return false;
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  return true;
}

function withTimeout<T>(promise: Promise<T>, ms: number, message: string): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new BackendError(message)), ms);
  });
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}

const unavailable = (backend: string) => `The ${backend} backend isn't available on this server`;

/** Why a start or a wake can't run now: the backend's concurrency cap. */
export function capReachedReason(label: string, cap: number): string {
  return `${cap} ${label} sandbox${cap === 1 ? " runs" : "es run"} already, its cap: a new one starts when one stops (raise the cap in Settings › Sandboxes)`;
}

/**
 * The fork's cloud sandboxes (`docs/codeharden-cloud-sandboxes.md` §3): what upstream's
 * `SandboxService` does for Docker, for every cloud backend through `CloudExecutionBackend`.
 * Placement, reattach and release follow upstream's steps and keep its outcomes and messages
 * (the clone check is upstream's own); only the backend differs.
 */
export class CloudSandboxes {
  constructor(private readonly deps: CloudSandboxesDeps) {}

  /** The backend for `id`, or undefined when this server has no driver for it. */
  async backend(id: CloudBackendId): Promise<CloudExecutionBackend | undefined> {
    return (await this.deps.backends).get(id);
  }

  /** Every backend this server can drive. */
  async all(): Promise<CloudExecutionBackend[]> {
    return [...(await this.deps.backends).values()];
  }

  /** Every backend this server can drive and whether it can be used now (for `project`, may). */
  async statuses(project?: Project) {
    const backends = [...(await this.deps.backends).values()];
    return Promise.all(backends.map((backend) => this.status(backend.id, project)));
  }

  /** One backend's status, as upstream's `BackendStatus`. */
  async status(id: CloudBackendId, project?: Project) {
    const backend = await this.backend(id);
    if (!backend) {
      return {
        backend: id,
        available: false,
        code: "detect_failed" as const,
        version: null,
        reason: unavailable(id),
        fix: null,
      };
    }
    // Off, or missing a credential: refused without asking the provider.
    const status = await this.deps.readiness.check(backend);
    if (status.available && project && project.kind !== "github") {
      return {
        ...asBackendStatus(status),
        available: false,
        code: "unsupported_project" as const,
        reason: CLOUD_NOT_GITHUB,
      };
    }
    return asBackendStatus(status);
  }

  /** Refuse switching `project` to the cloud backend `id` when it can't use it (PATCH). */
  async assertUsable(project: Project, id: CloudBackendId): Promise<void> {
    if (project.execution.backend === id) return;
    const status = await this.status(id, project);
    if (!status.available) {
      const reason = [status.reason, status.fix].filter(Boolean).join(". ");
      throw new ServiceError(400, "backend_unavailable", reason || unavailable(id));
    }
  }

  /** Upstream's start rules for a sandbox: a GitHub project, a provider without credentials. */
  assertStartable(project: Project, provider: ProviderInfo | undefined): void {
    if (project.kind !== "github") {
      throw new ServiceError(400, "backend_unavailable", CLOUD_NOT_GITHUB);
    }
    if (provider && !provider.capabilities.credentialFree) {
      throw new ServiceError(400, "sandbox_credentials_unavailable", CREDENTIALS_UNAVAILABLE);
    }
  }

  /**
   * Make the session's sandbox and connect to its runner, as upstream's `place` does for
   * Docker: check the backend, prepare its image, make the sandbox with the runner in it, link
   * to it and wait for the handshake and the MCP proxy. Returns the runner's journal id. On
   * failure, what was made is removed.
   */
  async place(
    session: Session,
    project: Project,
    home: Pick<ProviderInfo, "capabilities"> | undefined,
    id: CloudBackendId,
  ): Promise<string> {
    const backend = await this.backend(id);
    const status = await this.status(id, project);
    if (!backend || !status.available) {
      const reason = [status.reason, status.fix].filter(Boolean).join(". ");
      throw new ServiceError(503, "backend_unavailable", reason || unavailable(id));
    }
    if (home && !home.capabilities.credentialFree) {
      throw new ServiceError(400, "sandbox_credentials_unavailable", CREDENTIALS_UNAVAILABLE);
    }
    // The spending cap, or spending that can't be counted: no new sandbox (fails closed).
    const refusal = this.deps.caps.refusal(backend);
    if (refusal) throw new ServiceError(409, "spending_cap", refusal);
    // A queued start holds its slot already (`hardenMayStart`); any other takes one now.
    const cap = this.deps.settings(backend).concurrency;
    if (!this.deps.capacity.tryHold(id, session.id, cap)) {
      throw new ServiceError(409, "cap_reached", capReachedReason(backend.driver.label, cap));
    }
    try {
      return await this.make(session, project, backend);
    } finally {
      this.deps.capacity.release(id, session.id);
    }
  }

  private async make(
    session: Session,
    project: Project,
    backend: CloudExecutionBackend,
  ): Promise<string> {
    const id = backend.id;
    const { image } = await backend.prepare((line) => this.deps.log?.(`${id}: ${line}`));
    const limits = this.deps.limits ?? DEFAULT_SANDBOX_LIMITS;
    const recordId = `${session.id.slice(0, 8)}-${randomBytes(3).toString("hex")}`;
    const ref = await backend.provision({
      recordId,
      sessionId: session.id,
      projectId: project.id,
      image,
      cpus: limits.cpus,
      memoryMb: limits.memoryMb,
      fake: this.deps.fake,
    });
    try {
      const client = this.addRunner(backend, recordId, ref, {
        sessionId: session.id,
        projectId: project.id,
        imageVersion: CODEDEN_VERSION,
      });
      const ms = this.deps.connectTimeoutMs ?? 120_000;
      await withTimeout(
        client.start(),
        ms,
        `The runner in ${ref.container} did not answer within ${Math.round(ms / 1000)} s`,
      );
      const runnerId = client.status.runnerId;
      if (!runnerId) throw new BackendError(`The runner in ${ref.container} reported no id`);
      // The MCP proxy is configured right after the handshake; the session's tools need it.
      await waitFor(() => client.mcpProxyUrl !== null, 15_000);
      if (!client.status.providers.some((p) => p.id === session.provider)) {
        throw new ServiceError(400, "sandbox_credentials_unavailable", CREDENTIALS_UNAVAILABLE);
      }
      this.deps.capacity.setRunning(id, ref.container, true);
      return runnerId;
    } catch (error) {
      await this.deps.hub.remove(recordId, { deleted: true }).catch(() => undefined);
      await backend.remove(ref).catch(() => undefined);
      throw error;
    }
  }

  private addRunner(
    backend: CloudExecutionBackend,
    recordId: string,
    ref: SandboxRef,
    owner: { sessionId: string | null; projectId: string | null; imageVersion: string | null },
  ) {
    const dir = backend.driver.runnerHome(ref.container);
    return this.deps.hub.add({
      id: recordId,
      backend: backend.id,
      link: backend.openLink(ref),
      // Reached only through the link: there is no lock file on this machine to find.
      dir,
      lockFile: `${dir}/runner/runner.json`,
      launch: null,
      sandboxRef: ref.container,
      projectId: owner.projectId,
      sessionId: owner.sessionId,
      imageVersion: owner.imageVersion,
    });
  }

  /**
   * After a server restart: link again to every cloud sandbox that wasn't deleted, resuming it
   * (and its runner) when it had stopped. The client then resumes the runner's journal from its
   * ack position. A sandbox that is gone marks its runner deleted.
   */
  async reattach(): Promise<void> {
    const records = listRunnerRecords(this.deps.db).filter(
      (r) => isCloudBackendId(r.backend) && r.state !== "deleted" && r.sandboxRef,
    );
    // Sandboxes the lifecycle stopped on purpose stay stopped: the next message wakes them.
    let marks: Set<string>;
    try {
      marks = new Set(this.deps.ledgerDb.marks().map((m) => `${m.backend}/${m.sandbox}`));
    } catch {
      marks = new Set();
    }
    for (const record of records) {
      if (this.deps.hub.client(record.id)) continue;
      if (marks.has(`${record.backend}/${record.sandboxRef}`)) continue;
      const id = record.backend as CloudBackendId;
      const backend = await this.backend(id);
      if (!backend) {
        this.deps.log?.(`sandboxes: ${record.id} needs ${id}, which this server can't drive`);
        continue;
      }
      const ref = hardenSandboxRefFor(id, record.sandboxRef as string);
      try {
        const state = await backend.state(ref);
        if (state === null) {
          this.deps.log?.(`sandboxes: ${ref.container} is gone; runner ${record.id} deleted`);
          await this.deps.hub.remove(record.id, { deleted: true });
          continue;
        }
        if (state === "exited") await backend.start(ref);
      } catch (error) {
        // The provider isn't reachable now: link anyway, the client retries until it is.
        this.deps.log?.(`sandboxes: checking ${ref.container}: ${errorMessage(error)}`);
      }
      const client = this.addRunner(backend, record.id, ref, record);
      client
        .start()
        .catch((error: unknown) =>
          this.deps.log?.(`sandboxes: ${record.id}: ${errorMessage(error)}`),
        );
    }
  }

  /** Stop a session's sandbox, keeping its disk, and drop its link so nothing retries it. */
  async stopRecord(backend: CloudExecutionBackend, record: RunnerRecord): Promise<void> {
    await this.deps.hub.remove(record.id);
    await backend.stop(hardenSandboxRefFor(backend.id, record.sandboxRef as string));
  }

  /**
   * Link to a session's sandbox again: resume it and start its runner when it had stopped
   * (`resume`), then replace the hub's client and wait for the handshake. The client resumes the
   * runner's journal from its ack position; recovery then continues a turn that was cut off.
   */
  async relink(
    backend: CloudExecutionBackend,
    record: RunnerRecord,
    opts: { resume: boolean } = { resume: true },
  ): Promise<void> {
    const ref = hardenSandboxRefFor(backend.id, record.sandboxRef as string);
    if (opts.resume) await backend.start(ref);
    await this.deps.hub.remove(record.id);
    const client = this.addRunner(backend, record.id, ref, record);
    const ms = this.deps.connectTimeoutMs ?? 120_000;
    await withTimeout(
      client.start(),
      ms,
      `The runner in ${ref.container} did not answer within ${Math.round(ms / 1000)} s`,
    );
    try {
      this.deps.ledgerDb.unmark(backend.id, ref.container);
    } catch {
      // The ledger can't be read: the mark stays until it can.
    }
  }

  /**
   * Remove an archived session's cloud sandbox, with upstream's rule (#337): uncommitted
   * changes, unpushed commits and stashes keep it unless `force`, and so does a clone that
   * can't be checked; a stopped sandbox is resumed to check it.
   */
  async release(
    session: Session,
    record: RunnerRecord,
    opts: { force: boolean },
  ): Promise<WorktreeCleanupOutcome> {
    const id = record.backend as CloudBackendId;
    const backend = await this.backend(id);
    if (!backend) return { status: "failed", message: `${unavailable(id)}, so it can't remove it` };
    const ref = hardenSandboxRefFor(id, record.sandboxRef as string);
    // A sandbox the lifecycle stopped has no link: link again so its clone can be checked.
    if (!opts.force && !this.deps.hub.client(record.id)) {
      await this.relink(backend, record).catch((error: unknown) =>
        this.deps.log?.(`sandboxes: waking ${ref.container} to check it: ${errorMessage(error)}`),
      );
    }
    const check = await checkClone({
      runner: this.deps.hub.forRunnerId(session.runnerId as string),
      docker: backend,
      ref,
      cwd: session.cwd,
      wakeMs: opts.force ? 0 : (this.deps.connectTimeoutMs ?? 120_000),
    });
    if (!opts.force) {
      const kept = keptOutcome(check);
      if (kept) {
        this.deps.log?.(
          `sandboxes: kept ${ref.container} of session ${session.id}: ${kept.message}`,
        );
        return kept;
      }
    }
    try {
      await this.deps.hub.remove(record.id);
      await backend.remove(ref);
    } catch (error) {
      return { status: "failed", message: errorMessage(error) };
    }
    await this.deps.hub.remove(record.id, { deleted: true });
    const deleted = deletedMessage(check);
    this.deps.log?.(
      `sandboxes: removed ${ref.container} with session ${session.id}${deleted ? ` (${deleted})` : ""}`,
    );
    return {
      status: "removed",
      message: deleted,
      ...(check.kind === "work" ? { unpushed: check.work } : {}),
    };
  }
}
