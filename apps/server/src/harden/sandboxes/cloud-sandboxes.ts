import { randomBytes } from "node:crypto";
import {
  type CloudBackendId,
  type CloudBackendSettings,
  CODEDEN_VERSION,
  type HardenSandboxProjectSettings,
  hardenSandboxRefFor,
  type Project,
  type ProviderInfo,
  type RunnerRecord,
  type SandboxRef,
  type Session,
  type WorktreeCleanupOutcome,
} from "@codeden/contracts";
import type { Db } from "../../db/client";
import { BackendError } from "../../execution/backend";
import { DEFAULT_SANDBOX_LIMITS, type SandboxHub } from "../../execution/sandboxes";
import { errorMessage, ServiceError } from "../../services/errors";
import { asBackendStatus, type CloudExecutionBackend } from "./backend";
import type { SandboxCapacity } from "./capacity";
import { reattachCloud, reclaimCreate, releaseCloud } from "./cloud-paths";
import type { ComputeLedgerDb } from "./ledger-db";
import type { FinishOptions } from "./lifecycle-usage";
import { sandboxNetwork } from "./network";
import type { BackendReadiness } from "./readiness";
import type { CloudBackends } from "./registry";
import { assertSignedIn, type ProviderSignIn } from "./sign-in/credentials";
import type { SpendingCaps } from "./spend";
import { atStep, awaitRunnerHandshake } from "./start-failure";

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
  /** Provider credentials for sandboxes: whether a provider may start in one (C6). */
  signIn: ProviderSignIn;
  /** A backend's settings (its concurrency cap, its network). */
  settings: (backend: CloudExecutionBackend) => CloudBackendSettings;
  /** A project's overrides (its network). */
  projectSettings?: (projectId: string) => Pick<HardenSandboxProjectSettings, "network">;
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

const unavailable = (backend: string) => `The ${backend} backend isn't available on this server`;

/** Why a start or a wake can't run now: the backend's concurrency cap. */
export function capReachedReason(label: string, cap: number): string {
  return `${cap} ${label} sandbox${cap === 1 ? " runs" : "es run"} already, its cap: a new one starts when one stops (raise the cap in Settings › Sandboxes)`;
}

/** Why the gate refused a start or a resume. */
export interface GateRefusal {
  code: "spending_cap" | "cap_reached";
  reason: string;
}

/** A sandbox's last run is booked before it is removed (set by the lifecycle). */
export type FinishRun = (
  backend: CloudExecutionBackend,
  name: string,
  record: RunnerRecord | undefined,
  session: Session | undefined,
  opts?: FinishOptions,
) => Promise<void>;

/**
 * The fork's cloud sandboxes (`docs/codeharden-cloud-sandboxes.md` §3): what upstream's
 * `SandboxService` does for Docker, for every cloud backend through `CloudExecutionBackend`.
 * Placement, reattach and release follow upstream's steps and keep its outcomes and messages
 * (the clone check is upstream's own); only the backend differs.
 */
export class CloudSandboxes {
  /** Books a sandbox's last run before it is removed; the lifecycle sets it when it starts. */
  finishRun: FinishRun | null = null;
  /** Sessions whose stopped sandbox reattach left stopped, and why (the lifecycle notes them). */
  readonly held: { sessionId: string; reason: string }[] = [];
  /** Resolves once a runner record's latest sign-in delivery is done (set with the lifecycle). */
  delivered: (recordId: string) => Promise<void> = () => Promise.resolve();

  constructor(readonly deps: CloudSandboxesDeps) {}

  /**
   * The one gate every start and every resume of a paid sandbox goes through: a start, a wake,
   * the forced resume of a turn its provider cut off, a rollover, reattach after a restart and
   * the wake that checks a clone before Delete. Refused with the reason at the spending cap or
   * while spending can't be counted (an unreadable or missing ledger, no price), and at the
   * concurrency cap. On yes `key` holds a slot, which the caller releases once the sandbox runs
   * (`capacity.setRunning`) or the attempt failed.
   */
  admit(backend: CloudExecutionBackend, key: string): GateRefusal | null {
    const refusal = this.deps.caps.refusal(backend);
    if (refusal) return { code: "spending_cap", reason: refusal };
    const cap = this.deps.settings(backend).concurrency;
    if (!this.deps.capacity.tryHold(backend.id, key, cap)) {
      return { code: "cap_reached", reason: capReachedReason(backend.driver.label, cap) };
    }
    return null;
  }

  /** `admit`, throwing the refusal as the 409 a person sees. */
  assertAdmitted(backend: CloudExecutionBackend, key: string): void {
    const no = this.admit(backend, key);
    if (no) throw new ServiceError(409, no.code, no.reason);
  }

  /** Book the sandbox's last run (never throws), before it is removed. */
  async finish(
    backend: CloudExecutionBackend,
    name: string,
    record: RunnerRecord | undefined,
    session: Session | undefined,
    opts?: FinishOptions,
  ): Promise<void> {
    await this.finishRun?.(backend, name, record, session, opts).catch((error: unknown) =>
      this.deps.log?.(`sandboxes: booking ${name} before removal: ${errorMessage(error)}`),
    );
  }

  /** Whether the lifecycle stopped this sandbox on purpose; null when the ledger can't say. */
  markedStopped(backend: string, name: string): boolean | null {
    try {
      return this.deps.ledgerDb.marks().some((m) => m.backend === backend && m.sandbox === name);
    } catch {
      return null;
    }
  }

  /** The backend for `id`, or undefined when this server has no driver for it. */
  async backend(id: CloudBackendId): Promise<CloudExecutionBackend | undefined> {
    return (await this.deps.backends).get(id);
  }

  /**
   * Resolves once the backends' drivers are loaded (their modules are imported lazily), whether
   * or not that worked: the server's close waits for it, so no import outlives the server.
   */
  async loaded(): Promise<void> {
    await this.deps.backends.catch(() => undefined);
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

  /**
   * Upstream's start rules for a sandbox: a GitHub project, and a provider that needs no
   * sign-in or has one stored for sandboxes (C6, in place of upstream's credential-free rule).
   */
  assertStartable(project: Project, provider: ProviderInfo | undefined): void {
    if (project.kind !== "github") {
      throw new ServiceError(400, "backend_unavailable", CLOUD_NOT_GITHUB);
    }
    if (provider) assertSignedIn(this.deps.signIn, provider.id, provider);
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
    assertSignedIn(
      this.deps.signIn,
      session.provider,
      home && { ...home, displayName: session.provider },
    );
    // The spending cap, spending that can't be counted (fails closed), the concurrency cap. A
    // queued start holds its slot already (`hardenMayStart`); any other takes one now.
    this.assertAdmitted(backend, session.id);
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
    const { image } = await backend
      .prepare((line) => this.deps.log?.(`${id}: ${line}`))
      .catch((error: unknown) => {
        throw atStep(error, "preparing the runner image");
      });
    const limits = this.deps.limits ?? DEFAULT_SANDBOX_LIMITS;
    const recordId = `${session.id.slice(0, 8)}-${randomBytes(3).toString("hex")}`;
    const since = Date.now();
    const spec = { recordId, sessionId: session.id, projectId: project.id, image };
    const ref = await backend
      .provision(
        { ...spec, cpus: limits.cpus, memoryMb: limits.memoryMb, fake: this.deps.fake },
        { network: this.networkFor(backend, session, project) },
      )
      .catch(async (error: unknown) => {
        await reclaimCreate(this, backend, recordId, session, since);
        throw atStep(error, "making the sandbox and starting its runner");
      });
    let step = "linking to the runner";
    try {
      const client = this.addRunner(backend, recordId, ref, {
        sessionId: session.id,
        projectId: project.id,
        imageVersion: CODEDEN_VERSION,
      });
      await this.handshake(backend, ref.container, client, "starting the session");
      const runnerId = client.status.runnerId;
      if (!runnerId) throw new BackendError(`The runner in ${ref.container} reported no id`);
      // Its sign-in went first, right after the handshake (C6); then the MCP proxy, which the
      // session's tools need.
      step = "sending the runner the provider's sign-in";
      await this.delivered(recordId);
      step = "waiting for the runner's tool proxy";
      await waitFor(() => client.mcpProxyUrl !== null, 15_000);
      if (!client.status.providers.some((p) => p.id === session.provider)) {
        throw new ServiceError(
          400,
          "sandbox_credentials_unavailable",
          `${session.provider} isn't installed in ${backend.driver.label}'s sandboxes`,
        );
      }
      this.deps.capacity.setRunning(id, ref.container, true);
      return runnerId;
    } catch (error) {
      await this.deps.hub.remove(recordId, { deleted: true }).catch(() => undefined);
      // The sandbox ran while its runner was awaited: that run is booked before it goes.
      await this.finish(backend, ref.container, undefined, session, { since });
      await backend.remove(ref).catch(() => undefined);
      throw atStep(error, step);
    }
  }

  /** A session's sandbox network (§9.3): its project's switch, else its backend's. */
  networkFor(backend: CloudExecutionBackend, session: Session, project: Project) {
    return sandboxNetwork(
      this.deps.settings(backend),
      this.deps.projectSettings?.(project.id) ?? { network: null },
      this.deps.signIn.apiHosts(session.provider),
    );
  }

  /** Put the sandbox's runner in the hub, linked through the backend (not started yet). */
  addRunner(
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
   * Wait for the runner's handshake in sandbox `name` (`connectTimeoutMs`, 120 s by default). A
   * runner that doesn't answer in time fails with the step, the link's last error and the
   * runner's own output, read before the caller removes the sandbox (`start-failure.ts`).
   */
  handshake(
    backend: CloudExecutionBackend,
    name: string,
    client: { start(): Promise<void>; status: { lastError: string | null } },
    during: string,
  ): Promise<void> {
    return awaitRunnerHandshake({
      backend,
      name,
      start: client.start(),
      ms: this.deps.connectTimeoutMs ?? 120_000,
      during,
      lastLinkError: () => client.status.lastError,
      known: () => this.deps.signIn.knownValues(),
      log: this.deps.log,
    });
  }

  /** After a server restart: link again, resuming only through the gate (`cloud-paths.ts`). */
  reattach(): Promise<void> {
    return reattachCloud(this);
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
    await this.handshake(backend, ref.container, client, "waking the sandbox");
    // The new link's sign-in is sent before anything else can reach its runner (C6).
    await this.delivered(record.id);
    try {
      this.deps.ledgerDb.unmark(backend.id, ref.container);
    } catch {
      // The ledger can't be read: the mark stays until it can.
    }
  }

  /**
   * Remove an archived session's cloud sandbox by upstream's rule (#337), resuming a stopped
   * one to check its clone only through the gate, and booking its last run first.
   */
  release(
    session: Session,
    record: RunnerRecord,
    opts: { force: boolean },
  ): Promise<WorktreeCleanupOutcome> {
    return releaseCloud(this, session, record, opts);
  }
}
