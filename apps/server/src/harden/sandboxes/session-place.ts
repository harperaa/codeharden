import {
  type CloudBackendId,
  HARDEN_PLACEMENT_LOCKED_REASON,
  type HardenSessionPlace,
  hardenSandboxRefFor,
  isCloudBackendId,
  type Project,
  ProjectExecutionBackend,
  type Session,
  type StartSessionRequest,
} from "@codeden/contracts";
import { badRequest, ServiceError } from "../../services/errors";
import { hardenStartQueue } from "./hooks";
import { type HardenPlacementsView, sizeLabel } from "./placements";
import { assertSignedIn } from "./sign-in/credentials";
import type { HardenSandboxService } from "./wrapper";

/** A start's place: the project as the session sees it, and how to keep the choice once it exists. */
export interface HardenStartPlacement {
  /** The project with the chosen backend in place of its own; the same project without a choice. */
  project: Project | null;
  /** Its backend's sandboxes are at their concurrency cap: the session waits in `queued`. */
  queued: boolean;
  /** Keep the choice for the new session (its start, a retried start and a restart use it). */
  keep(sessionId: string): void;
}

const NOTHING_TO_KEEP: HardenStartPlacement["keep"] = () => undefined;

/**
 * Where sessions run, for the picker and for a start (`docs/codeharden-cloud-sandboxes.md` §8):
 * a start's `hardenPlacement` is checked here on the server, never trusted from the client, and
 * the session's place is read from its runner record, the place it chose or its project.
 */
export class HardenSessionPlaces {
  constructor(
    private readonly sandboxes: HardenSandboxService,
    private readonly view: HardenPlacementsView,
  ) {}

  /**
   * Check a start's `hardenPlacement`: anything but this computer is refused for the
   * orchestrator and PMs; another place must be one this server has and can use now for the
   * project (on, set up, its last check passed, a GitHub project), as the picker shows it. The
   * provider's sign-in is then checked by upstream's `assertStartable` against the project as
   * the session sees it. Without a choice the session follows its project.
   */
  async start(req: StartSessionRequest, project: Project | null): Promise<HardenStartPlacement> {
    const backend = req.hardenPlacement;
    if (backend === undefined) {
      const own = req.role === "agent" ? (project?.execution?.backend ?? "local") : "local";
      return this.capped(req, project, own, NOTHING_TO_KEEP);
    }
    if (req.role !== "agent" || !project) {
      if (backend !== "local") throw badRequest(HARDEN_PLACEMENT_LOCKED_REASON, "placement_locked");
      return { project, queued: false, keep: NOTHING_TO_KEEP };
    }
    if (backend !== "local" && backend !== project.execution.backend) {
      const place = await this.view.one(project, backend, { role: req.role });
      if (!place) {
        throw badRequest(`New sessions can't run on ${backend} here`, "unknown_backend");
      }
      if (!place.available) {
        const reason = [place.reason, place.fix].filter(Boolean).join(". ");
        throw new ServiceError(
          400,
          "backend_unavailable",
          reason || `${place.label} can't be used now`,
        );
      }
    }
    const placed =
      backend === project.execution.backend
        ? project
        : { ...project, execution: { ...project.execution, backend } };
    return this.capped(req, placed, backend, (sessionId) =>
      this.sandboxes.placements.set(sessionId, backend),
    );
  }

  /**
   * The caps of a start on `backend` (§10.1, §14 question 3): refused with the reason when the
   * backend's spending cap is reached or its spending can't be counted; queued (upstream's
   * `queued`) when its sandboxes are at their concurrency cap. Its last step is synchronous, so
   * the slot it holds is the one this start gets.
   */
  private async capped(
    req: StartSessionRequest,
    project: Project | null,
    backend: string,
    keep: (sessionId: string) => void,
  ): Promise<HardenStartPlacement> {
    // A provider that needs a sign-in starts in a sandbox only with one stored for sandboxes
    // (C6); a start that names no provider is checked once it has one (`assertStartable`).
    const sandboxed = backend === "docker" || isCloudBackendId(backend);
    if (req.role === "agent" && sandboxed && req.provider && req.provider !== "auto") {
      assertSignedIn(this.sandboxes.signIn, req.provider);
    }
    if (req.role === "agent" && isCloudBackendId(backend)) {
      // Whether the backend can be used now (on, set up, its last check passed, a GitHub
      // project): asked for every start, the project's own backend included, so a start that
      // can't run fails here with the reason, not later at launch.
      const status = await this.sandboxes.cloud.status(backend, project ?? undefined);
      if (!status.available) {
        const reason = [status.reason, status.fix].filter(Boolean).join(". ");
        throw new ServiceError(
          400,
          "backend_unavailable",
          reason || `${backend} can't be used now`,
        );
      }
      const cloud = await this.sandboxes.cloud.backend(backend);
      const refusal = cloud ? this.sandboxes.caps.refusal(cloud) : null;
      if (refusal) throw new ServiceError(409, "spending_cap", refusal);
    }
    const queue = hardenStartQueue(this.sandboxes, req, backend);
    return {
      project,
      queued: queue.queued,
      keep: (sessionId) => {
        keep(sessionId);
        queue.keep(sessionId, this.sandboxes.sessionStatus(sessionId));
      },
    };
  }

  /** Where the session runs, or will once its start makes its sandbox. */
  async place(session: Session, project: Project | null): Promise<HardenSessionPlace> {
    const none = {
      sessionId: session.id,
      sandbox: null,
      state: null,
      region: null,
      sizeLabel: null,
      runStartedAt: null,
      runExpiresAt: null,
      costUsd: null,
      costSource: null,
    };
    const record = session.runnerId ? this.sandboxes.runnerRecord(session.runnerId) : undefined;
    const sandboxed = ProjectExecutionBackend.safeParse(record?.backend);
    if (
      record &&
      !record.home &&
      sandboxed.success &&
      sandboxed.data !== "local" &&
      record.sandboxRef
    ) {
      const labelled = await this.labelled(sandboxed.data);
      if (record.state === "deleted") {
        // What its runs cost stays the session's after its sandbox is gone.
        const booked = isCloudBackendId(sandboxed.data)
          ? this.booked(sandboxed.data, record.sandboxRef)
          : null;
        return {
          ...none,
          ...labelled,
          sandbox: record.sandboxRef,
          status: "gone",
          ...(booked
            ? { costUsd: booked.costUsd, costSource: "estimated" as const, ...booked.parts }
            : {}),
        };
      }
      return { ...none, ...labelled, ...(await this.details(sandboxed.data, record.sandboxRef)) };
    }
    if (session.runnerId) return { ...none, ...(await this.labelled("local")), status: "placed" };
    // Not placed yet (or its start failed): where its start will put it.
    const backend =
      session.role === "agent" && project
        ? this.sandboxes.effective(session, project).execution.backend
        : "local";
    return { ...none, ...(await this.labelled(backend)), status: "pending" };
  }

  /** A place's name and kind. */
  private async labelled(backend: ProjectExecutionBackend) {
    if (backend === "local")
      return { backend, label: "This computer", where: "this-computer" as const };
    if (backend === "docker") return { backend, label: "Docker", where: "container" as const };
    const cloud = isCloudBackendId(backend)
      ? await this.sandboxes.cloud.backend(backend)
      : undefined;
    return { backend, label: cloud?.driver.label ?? backend, where: "cloud" as const };
  }

  /**
   * What the compute ledger booked for a sandbox, with its data transfer and storage parts
   * (each only when there is some); null when it has nothing or can't be read.
   */
  private booked(
    backend: CloudBackendId,
    name: string,
  ): { costUsd: number; parts: Pick<HardenSessionPlace, "transferUsd" | "storageUsd"> } | null {
    try {
      const totals = this.sandboxes.ledger.sandboxTotals(backend, name);
      if (totals.rows === 0) return null;
      return {
        costUsd: totals.costUsd,
        parts: {
          ...(totals.transferUsd > 0 ? { transferUsd: totals.transferUsd } : {}),
          ...(totals.storageUsd > 0 ? { storageUsd: totals.storageUsd } : {}),
        },
      };
    } catch {
      return null;
    }
  }

  /** What the backend reports of a placed sandbox: its state, region, size, run and cost. */
  private async details(backend: ProjectExecutionBackend, name: string) {
    const placed = { sandbox: name, status: "placed" as const };
    if (backend === "docker") {
      const { cpus, memoryMb } = this.sandboxes.dockerLimits;
      return { ...placed, sizeLabel: sizeLabel(cpus, memoryMb) };
    }
    const cloud = isCloudBackendId(backend)
      ? await this.sandboxes.cloud.backend(backend)
      : undefined;
    if (!cloud || !isCloudBackendId(backend)) return placed;
    const summary = await cloud.driver
      .get(hardenSandboxRefFor(backend, name).container)
      .catch(() => null);
    if (!summary) return placed;
    // The ledger's figure when it has one, else the provider's own, if any.
    const booked = this.booked(backend, name);
    if (booked !== null) summary.costUsd = booked.costUsd;
    if (booked !== null && summary.costSource !== "reported") summary.costSource = "estimated";
    return {
      ...(booked?.parts ?? {}),
      ...placed,
      state: summary.state,
      region: summary.region,
      sizeLabel:
        summary.vcpus !== null && summary.memoryMb !== null
          ? sizeLabel(summary.vcpus, summary.memoryMb)
          : null,
      runStartedAt: summary.runStartedAt,
      runExpiresAt: summary.runExpiresAt,
      costUsd: summary.costUsd,
      costSource: summary.costUsd === null ? null : summary.costSource,
    };
  }
}
