import {
  type CloudBackendId,
  type CloudSandboxSummary,
  type HardenLiveSandbox,
  type HardenLiveSandboxes,
  type HardenLiveSandboxState,
  type HardenSandboxListProblem,
  hardenSandboxRefFor,
  isCloudBackendId,
  type Project,
  type RunnerRecord,
  type SandboxRef,
  type SandboxSummary,
  type Session,
  sandboxRefFor,
  type WorktreeCleanupOutcome,
} from "@codeden/contracts";
import type { ExecutionBackend } from "../../execution/backend";
import { errorMessage, notFound } from "../../services/errors";
import type { HardenSandboxService } from "./wrapper";

/** A sandbox's backend on the page: Docker, or one of the cloud backends. */
export type LiveBackend = HardenLiveSandbox["backend"];

export interface SandboxesLiveDeps {
  sandboxes: HardenSandboxService;
  /** A session by id, archived ones included; undefined when it is gone. */
  session: (id: string) => Session | undefined;
  /** Every project, archived ones included. */
  projects: () => Project[];
  /**
   * Upstream's archive of a session: it stops the session (and its running turn) first, then
   * releases its sandbox by the unpushed-work rule.
   */
  archive: (sessionId: string, opts: { force: boolean }) => Promise<WorktreeCleanupOutcome>;
}

/** One listed sandbox before it is matched to its session. */
interface Found {
  backend: LiveBackend;
  backendLabel: string;
  name: string;
  state: HardenLiveSandboxState;
  sessionId: string | null;
  recordId: string | null;
  cloud: CloudSandboxSummary | null;
  version: string | null;
}

const DOCKER_STATES: Record<SandboxSummary["state"], HardenLiveSandboxState> = {
  running: "running",
  exited: "stopped",
  other: "unknown",
};

/**
 * Settings › Sandboxes, its live half (`docs/codeharden-cloud-sandboxes.md` §7): every sandbox
 * of this install on Docker and on each cloud backend, with its session; Stop keeps its disk;
 * Delete follows upstream's archive rule (a clone holding work that isn't pushed, or that can't
 * be checked, is kept unless forced). Only this install's sandboxes, by the backends' own
 * labels, can be stopped or deleted here.
 */
export class SandboxesPageLive {
  constructor(private readonly deps: SandboxesLiveDeps) {}

  /** Every sandbox each backend lists, and the backends that couldn't list theirs. */
  private async found(): Promise<{ found: Found[]; problems: HardenSandboxListProblem[] }> {
    const { sandboxes } = this.deps;
    const found: Found[] = [];
    const problems: HardenSandboxListProblem[] = [];
    const docker = sandboxes.docker;
    if (docker) {
      const status = await sandboxes.hardenDockerStatus();
      if (status?.available) {
        try {
          for (const s of await docker.list()) {
            found.push({
              backend: "docker",
              backendLabel: "Docker",
              name: s.container,
              state: DOCKER_STATES[s.state],
              sessionId: s.sessionId,
              recordId: s.recordId,
              cloud: null,
              version: s.version,
            });
          }
        } catch (error) {
          problems.push({ backendLabel: "Docker", message: errorMessage(error) });
        }
      } else if (status && status.code !== "not_found") {
        const why = status.reason ?? "Docker can't be reached";
        problems.push({
          backendLabel: "Docker",
          message: `${why}, so its containers aren't listed`,
        });
      }
    }
    for (const backend of await sandboxes.cloud.all()) {
      const { driver } = backend;
      // Listing needs the backend's credentials, not its switch: one turned off still lists.
      if ((await sandboxes.config.missing(driver)).length > 0) continue;
      try {
        for (const s of await driver.list()) {
          found.push({
            backend: backend.id,
            backendLabel: driver.label,
            name: s.name,
            state: s.state,
            sessionId: s.sessionId,
            recordId: s.recordId,
            cloud: s,
            version: s.version,
          });
        }
      } catch (error) {
        problems.push({ backendLabel: driver.label, message: errorMessage(error) });
      }
    }
    return { found, problems };
  }

  /** The live runner record of a sandbox, if it has one. */
  private recordOf(found: Pick<Found, "backend" | "name">): RunnerRecord | undefined {
    return this.deps.sandboxes
      .records()
      .find(
        (r) => r.backend === found.backend && r.sandboxRef === found.name && r.state !== "deleted",
      );
  }

  private row(found: Found, projects: Map<string, Project>): HardenLiveSandbox {
    const record = this.recordOf(found);
    const sessionId = record?.sessionId ?? found.sessionId;
    const session = sessionId ? this.deps.session(sessionId) : undefined;
    const projectId = session?.projectId ?? record?.projectId ?? found.cloud?.projectId ?? null;
    const live = !!record && !!session && !session.archivedAt;
    return {
      backend: found.backend,
      backendLabel: found.backendLabel,
      name: found.name,
      state: found.state,
      sessionId: session?.id ?? null,
      sessionTitle: session ? (session.title ?? session.purpose ?? null) : null,
      projectId,
      projectName: projectId ? (projects.get(projectId)?.name ?? null) : null,
      busy: live && session?.status === "running",
      orphan: !live,
      createdAt: found.cloud?.createdAt ?? null,
      runExpiresAt: found.cloud?.runExpiresAt ?? null,
      costUsd: found.cloud?.costUsd ?? null,
      costSource: found.cloud ? found.cloud.costSource : null,
      version: found.version,
    };
  }

  async list(remote: boolean): Promise<HardenLiveSandboxes> {
    const { found, problems } = await this.found();
    const projects = new Map(this.deps.projects().map((p) => [p.id, p]));
    const sandboxes = found
      .map((f) => this.row(f, projects))
      .sort(
        (a, b) =>
          (b.createdAt ?? "").localeCompare(a.createdAt ?? "") || a.name.localeCompare(b.name),
      );
    return { remote, sandboxes, problems };
  }

  /** The sandbox `name` on `backend`, only when that backend lists it as this install's. */
  private async find(
    backend: LiveBackend,
    name: string,
  ): Promise<{ found: Found; impl: ExecutionBackend; ref: SandboxRef }> {
    const { found } = await this.found();
    const match = found.find((f) => f.backend === backend && f.name === name);
    const impl = isCloudBackendId(backend)
      ? await this.deps.sandboxes.cloud.backend(backend)
      : this.deps.sandboxes.docker;
    if (!match || !impl) throw notFound(`No sandbox ${name} here`, "sandbox_not_found");
    const ref = isCloudBackendId(backend)
      ? hardenSandboxRefFor(backend as CloudBackendId, name)
      : sandboxRefFor(name);
    return { found: match, impl, ref };
  }

  /** Stop a sandbox, keeping its disk. Allowed from another device too. */
  async stop(backend: LiveBackend, name: string, remote: boolean): Promise<HardenLiveSandboxes> {
    const { impl, ref } = await this.find(backend, name);
    await impl.stop(ref);
    return this.list(remote);
  }

  /**
   * Delete a sandbox by upstream's archive rule. The sandbox of a session that isn't archived is
   * deleted by archiving the session, as upstream does: the session (and a turn it is running)
   * is stopped before its clone is checked, so nothing writes between the check and the delete.
   * With an archived session to check its clone through, it is upstream's release (kept with
   * upstream's message when it holds work that isn't pushed, unless forced); without one it is
   * kept unless forced, since nothing can be checked.
   */
  async remove(
    backend: LiveBackend,
    name: string,
    force: boolean,
  ): Promise<WorktreeCleanupOutcome> {
    const { found, impl, ref } = await this.find(backend, name);
    const record = this.recordOf(found);
    const sessionId = record?.sessionId ?? found.sessionId;
    const session = sessionId ? this.deps.session(sessionId) : undefined;
    if (record && session && session.runnerId === record.runnerId) {
      if (!session.archivedAt) return this.deps.archive(session.id, { force });
      const outcome = await this.deps.sandboxes.release(session, { force });
      if (outcome) return outcome;
    }
    return this.deps.sandboxes.removeUnowned(impl, ref, record, { force });
  }
}
