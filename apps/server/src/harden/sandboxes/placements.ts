import {
  type BackendStatus,
  type CloudBackendId,
  HARDEN_PLACEMENT_LOCKED_REASON,
  HARDEN_SANDBOX_PERSONAL_SETTINGS_NOTICE,
  type HardenPlacement,
  type HardenPlacements,
  hardenSandboxPrice,
  hourlyEstimateUsd,
  type Project,
  type ProjectExecutionBackend,
  type ProviderInfo,
  type Role,
  type SandboxSize,
} from "@codeden/contracts";
import type { CloudExecutionBackend } from "./backend";
import { CLOUD_NOT_GITHUB, capReachedReason } from "./cloud-sandboxes";
import { SIGN_IN_FIX } from "./sign-in/credentials";
import type { HardenSandboxService } from "./wrapper";

/**
 * The "Runs on" picker's places (`docs/codeharden-cloud-sandboxes.md` §8.1): this computer,
 * Docker and every cloud backend this server drives, each with whether a new session can run
 * there now and why not. Availability is the Sandboxes page's own (the readiness gate and the
 * last check, upstream's Docker detect), so the picker and a start agree; nothing here names a
 * cloud backend.
 */

/** The size label the page and the picker share, e.g. "2 vCPU · 4 GB". */
export function sizeLabel(vcpus: number, memoryMb: number): string {
  const gb = memoryMb / 1024;
  return `${vcpus} vCPU · ${Number.isInteger(gb) ? gb : gb.toFixed(1)} GB`;
}

const THIS_COMPUTER = "This computer";

/** A place with nothing to say about it yet. */
function base(
  backend: ProjectExecutionBackend,
  label: string,
  where: HardenPlacement["where"],
): HardenPlacement {
  return {
    backend,
    label,
    where,
    available: true,
    code: "ok",
    reason: null,
    fix: null,
    fixPage: null,
    region: null,
    size: null,
    capabilities: null,
    network: null,
    hourlyUsd: null,
  };
}

/**
 * The options a place list is for: the session's provider (its id, and as the home runner loaded
 * it, when it did), its role.
 */
export interface PlacementFor {
  provider?: Pick<ProviderInfo, "displayName" | "capabilities">;
  providerId?: string;
  role: Role;
}

export class HardenPlacementsView {
  constructor(private readonly sandboxes: HardenSandboxService) {}

  /** Every place a new session of `project` (null: the orchestrator) can run. */
  async list(project: Project | null, opts: PlacementFor): Promise<HardenPlacements> {
    const locked = opts.role === "agent" && project ? null : HARDEN_PLACEMENT_LOCKED_REASON;
    const places = await this.places(project, opts);
    const placements = locked
      ? places.map((p) =>
          p.backend === "local"
            ? p
            : {
                ...p,
                available: false,
                code: "role_locked" as const,
                reason: locked,
                fix: null,
                fixPage: null,
              },
        )
      : places;
    return {
      projectId: project?.id ?? null,
      placements,
      defaultBackend: locked || !project ? "local" : this.defaultFor(project, placements),
      locked,
      notice: HARDEN_SANDBOX_PERSONAL_SETTINGS_NOTICE,
      // Read once per project (§9.5): the picker warns before a sandbox session starts.
      protection:
        !locked && project
          ? ((await this.sandboxes.protection?.read(project).catch(() => null)) ?? null)
          : null,
    };
  }

  /** One place for `project`, as the list shows it; undefined when this server has no such place. */
  async one(
    project: Project,
    backend: ProjectExecutionBackend,
    opts: PlacementFor,
  ): Promise<HardenPlacement | undefined> {
    return (await this.places(project, opts, backend)).find((p) => p.backend === backend);
  }

  /** The Sandboxes page's default, when it is one of `placements`; else this computer. */
  pageDefault(placements: HardenPlacement[]): ProjectExecutionBackend {
    const stored = this.sandboxes.config.store.get().defaultBackend;
    return placements.some((p) => p.backend === stored) ? stored : "local";
  }

  /**
   * Where a new session starts unless the picker says otherwise: the project's own backend when
   * it isn't this computer, else the Sandboxes page's default (§7).
   */
  defaultFor(project: Project, placements: HardenPlacement[]): ProjectExecutionBackend {
    const own = project.execution.backend;
    if (own !== "local" && placements.some((p) => p.backend === own)) return own;
    return this.pageDefault(placements);
  }

  /** The places, all of them or only `only`, in the picker's order. */
  private async places(
    project: Project | null,
    opts: PlacementFor,
    only?: ProjectExecutionBackend,
  ): Promise<HardenPlacement[]> {
    const wanted = (b: ProjectExecutionBackend) => only === undefined || only === b;
    const out: HardenPlacement[] = [];
    if (wanted("local")) out.push(base("local", THIS_COMPUTER, "this-computer"));
    if (wanted("docker") && this.sandboxes.docker) out.push(await this.docker(project, opts));
    for (const backend of await this.sandboxes.cloud.all()) {
      if (wanted(backend.id)) out.push(await this.cloud(backend, project, opts));
    }
    return out;
  }

  /**
   * A sandbox place refused for the provider when it needs a sign-in and none is stored for
   * sandboxes (C6, the same rule a start passes), with the link to the page that adds one.
   */
  private credentials(place: HardenPlacement, opts: PlacementFor): HardenPlacement {
    if (!place.available || (!opts.providerId && !opts.provider)) return place;
    const reason = this.sandboxes.signIn.refusal(opts.providerId ?? "", opts.provider);
    if (!reason) return place;
    return {
      ...place,
      available: false,
      code: "needs_credentials",
      reason,
      fix: SIGN_IN_FIX,
      fixPage: "sandboxes",
    };
  }

  private async docker(project: Project | null, opts: PlacementFor): Promise<HardenPlacement> {
    const { cpus, memoryMb } = this.sandboxes.dockerLimits;
    const size: SandboxSize = {
      id: "fixed",
      vcpus: cpus,
      memoryMb,
      label: sizeLabel(cpus, memoryMb),
    };
    const place = { ...base("docker", "Docker", "container"), size };
    const status: BackendStatus | undefined = await this.sandboxes.hardenDockerStatus({
      project: project ?? undefined,
    });
    if (!status?.available) {
      return {
        ...place,
        available: false,
        code: status?.code ?? "detect_failed",
        reason: status?.reason ?? "Docker sandboxes are not available here",
        fix: status?.fix ?? null,
      };
    }
    return this.credentials(place, opts);
  }

  private async cloud(
    backend: CloudExecutionBackend,
    project: Project | null,
    opts: PlacementFor,
  ): Promise<HardenPlacement> {
    const { driver } = backend;
    const capabilities = driver.capabilities();
    const limits = this.sandboxes.sandboxLimits;
    const { size, region } = backend.placement(limits.cpus, limits.memoryMb);
    const settings = this.sandboxes.config.settings(driver);
    const override = project ? this.sandboxes.config.store.project(project.id).network : null;
    const place: HardenPlacement = {
      ...base(backend.id, driver.label, "cloud"),
      region,
      size,
      capabilities,
      network: capabilities.networkPolicy === "none" ? null : (override ?? settings.network),
      hourlyUsd:
        driver.hourlyEstimateUsd?.(size, region) ?? priceEstimate(backend.id, size, region),
    };
    // Off, not set up, or its last check failed: fixed on the Sandboxes page.
    const { status } = await this.sandboxes.readiness.view(backend, "if-untested");
    if (!status.available) {
      return {
        ...place,
        available: false,
        code: status.code,
        reason: status.reason ?? `${driver.label} can't be used now`,
        fix: status.fix,
        fixPage: "sandboxes",
      };
    }
    if (project && project.kind !== "github") {
      return { ...place, available: false, code: "unsupported_project", reason: CLOUD_NOT_GITHUB };
    }
    // Its monthly spending cap, or spending that can't be counted: no new sandbox there.
    const refusal = this.sandboxes.caps.refusal(backend);
    if (refusal) {
      return {
        ...place,
        available: false,
        code: "spending_cap",
        reason: refusal,
        fix: null,
        fixPage: "sandboxes",
      };
    }
    const checked = this.credentials(place, opts);
    if (!checked.available) return checked;
    // As many run as its concurrency cap allows: it can be chosen, and the start waits.
    if (this.sandboxes.capacity.count(backend.id) >= settings.concurrency) {
      return {
        ...checked,
        code: "cap_reached",
        reason: capReachedReason(driver.label, settings.concurrency),
      };
    }
    return checked;
  }
}

/** The price table's working-hour estimate for a size in a region; null without a price. */
function priceEstimate(
  backend: CloudBackendId,
  size: SandboxSize,
  region: string | null,
): number | null {
  const price = hardenSandboxPrice(backend, region);
  return price ? hourlyEstimateUsd(size, price) : null;
}
