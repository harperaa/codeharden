import {
  type CloudBackendId,
  type CloudBackendSettings,
  type CloudCredentialField,
  HARDEN_VERSION,
  type HardenBackendSpend,
  type HardenLedgerStartOver,
  type HardenPrepareStatus,
  type HardenSandboxBackendInfo,
  type HardenSandboxBackendStatus,
  type HardenSandboxesSettingsView,
  type HardenSandboxesStatus,
  type HardenSandboxPlaceChoice,
  type HardenSandboxSecretKey,
  type HardenSettleRun,
  isHardenSandboxSecretKey,
  type Project,
  type Session,
  type SetHardenSandboxesSettings,
} from "@codeden/contracts";
import { badRequest, forbidden, notFound, ServiceError } from "../../services/errors";
import { droppedProjects, loosenedSettings } from "./access";
import type { CloudExecutionBackend } from "./backend";
import { checkScopeChange, forgetImages } from "./credential-scope";
import { applyNetworkChange } from "./injection/apply";
import { servingBuild } from "./runner-bundle";
import type { HardenSandboxService } from "./wrapper";

/** The refusal another device gets for what only this computer may change. */
export function thisComputerOnly(what: string) {
  return forbidden(
    `Only the computer running the app can change this: ${what}.`,
    "this_computer_only",
  );
}

export interface SandboxesPageDeps {
  sandboxes: HardenSandboxService;
  /** The projects that aren't archived. */
  projects: () => Project[];
  /** A session and a project by id, for applying a changed network to their sandboxes (C8). */
  session?: (id: string) => Session | undefined;
  project?: (id: string) => Project | undefined;
  log?: (message: string) => void;
}

/**
 * Settings › Sandboxes, its settings half (`docs/codeharden-cloud-sandboxes.md` §7): what the
 * page shows of each backend, saving its settings, the backends' credentials and their checks.
 * A credential's value is taken in and handed to the keychain, never returned or logged.
 */
export class SandboxesPageSettings {
  constructor(private readonly deps: SandboxesPageDeps) {}

  private get config() {
    return this.deps.sandboxes.config;
  }

  private async backend(id: CloudBackendId): Promise<CloudExecutionBackend> {
    const backend = await this.deps.sandboxes.cloud.backend(id);
    if (!backend) throw notFound(`This server can't drive ${id}`, "unknown_backend");
    return backend;
  }

  /** Where new sessions can run by default: this computer, Docker, and each cloud backend. */
  private async choices(): Promise<HardenSandboxPlaceChoice[]> {
    const cloud = await this.deps.sandboxes.cloud.all();
    return [
      { backend: "local", label: "This computer" },
      ...(this.deps.sandboxes.docker ? [{ backend: "docker" as const, label: "Docker" }] : []),
      ...cloud.map((b) => ({ backend: b.id, label: b.driver.label })),
    ];
  }

  async view(remote: boolean): Promise<HardenSandboxesSettingsView> {
    const { config } = this;
    const cloud = await this.deps.sandboxes.cloud.all();
    const backends: HardenSandboxBackendInfo[] = await Promise.all(
      cloud.map(async ({ id, driver }) => ({
        backend: id,
        label: driver.label,
        description: driver.description,
        capabilities: driver.capabilities(),
        credentials: await config.credentials(driver),
        settings: config.settings(driver),
        snapshots: config.store.snapshots(id),
        setupGuide: driver.setupGuide ?? null,
      })),
    );
    const stored = config.store.get();
    const defaultChoices = await this.choices();
    const known = defaultChoices.some((c) => c.backend === stored.defaultBackend);
    return {
      remote,
      keychain: config.keychain,
      defaultBackend: known ? stored.defaultBackend : "local",
      defaultChoices,
      backends,
      projects: this.deps.projects().map((p) => ({
        projectId: p.id,
        name: p.name,
        settings: config.store.project(p.id),
      })),
    };
  }

  /**
   * Save what the page sent. Each backend must be one this server drives, with a region and a
   * size it offers; each project one that exists. From another device a request may change
   * anything but what loosens a sandbox (turning a backend on, opening a network, adding a
   * host, turning install scripts on): that is refused, and nothing is saved.
   */
  async save(request: SetHardenSandboxesSettings, remote: boolean) {
    const { config } = this;
    const stored = config.store.get().projects;
    // The page lists the projects that aren't archived: an archived project's overrides are kept
    // as they are (they apply again if it comes back), never read as dropped.
    const shown = new Set(this.deps.projects().map((p) => p.id));
    const hidden = Object.fromEntries(
      Object.entries(stored).filter(([id]) => !shown.has(id) && !(id in request.projects)),
    );
    const next = droppedProjects(stored, {
      ...request,
      projects: { ...hidden, ...request.projects },
    });
    const choices = await this.choices();
    if (!choices.some((c) => c.backend === next.defaultBackend)) {
      throw badRequest(`New sessions can't run on ${next.defaultBackend} here`, "unknown_backend");
    }
    const labels = new Map<CloudBackendId, string>();
    for (const [id, settings] of Object.entries(next.backends) as [
      CloudBackendId,
      CloudBackendSettings,
    ][]) {
      const { driver } = await this.backend(id);
      labels.set(id, driver.label);
      const { regions, sizes } = driver.capabilities();
      if (settings.region && !regions.some((r) => r.id === settings.region)) {
        throw badRequest(`${driver.label} has no region ${settings.region}`, "unknown_region");
      }
      if (settings.sizeId && !sizes.some((s) => s.id === settings.sizeId)) {
        throw badRequest(`${driver.label} has no size ${settings.sizeId}`, "unknown_size");
      }
    }
    for (const projectId of Object.keys(request.projects)) {
      if (!shown.has(projectId) && !(projectId in stored)) {
        throw notFound(`No project ${projectId}`, "project_not_found");
      }
    }
    if (remote) {
      // A backend never set has its driver's defaults: compared with what the page shows.
      const drivers = new Map((await this.deps.sandboxes.cloud.all()).map((b) => [b.id, b]));
      const before = {
        backend: (id: CloudBackendId) => {
          const backend = drivers.get(id);
          return backend ? config.settings(backend.driver) : config.store.backend(id, false);
        },
        project: (id: string) => config.store.project(id),
      };
      const loosened = loosenedSettings(before, next, (id) => labels.get(id) ?? id);
      if (loosened.length > 0) throw thisComputerOnly(loosened.join(", "));
    }
    const previous = config.store.get();
    config.store.save(next);
    for (const [id, settings] of Object.entries(next.backends) as [CloudBackendId, unknown][]) {
      if (JSON.stringify(previous.backends[id]) !== JSON.stringify(settings)) {
        this.deps.sandboxes.readiness.forget(id);
      }
    }
    const applied = await this.applyNetwork(previous, next);
    // Public links switched off, a backend off, a shorter lifetime: open links close now (I-C).
    await this.deps.sandboxes.publicLinks?.sweep();
    return { ...(await this.view(remote)), ...(applied ? { applied } : {}) };
  }

  /**
   * A changed network (the mode or the extra hosts of a backend, a project's switch) reaches
   * that backend's or project's sandboxes now (C8, `allow-list-live`).
   */
  private async applyNetwork(
    before: SetHardenSandboxesSettings,
    after: SetHardenSandboxesSettings,
  ) {
    const { session, project } = this.deps;
    if (!session || !project) return null;
    const net = (s: Partial<CloudBackendSettings> | undefined) =>
      JSON.stringify([s?.network ?? null, s?.extraHosts ?? []]);
    const backends = new Set(
      Object.keys({ ...before.backends, ...after.backends }).filter(
        (id) =>
          net(before.backends[id as CloudBackendId]) !== net(after.backends[id as CloudBackendId]),
      ),
    );
    const projects = new Set(
      Object.keys({ ...before.projects, ...after.projects }).filter(
        (id) => (before.projects[id]?.network ?? null) !== (after.projects[id]?.network ?? null),
      ),
    );
    if (backends.size === 0 && projects.size === 0) return null;
    return applyNetworkChange(
      { sandboxes: this.deps.sandboxes, session, project },
      { backends, projects },
    );
  }

  /** The backend whose credential `key` is, or a 404 for a key no backend here asks for. */
  private async ownerOf(
    key: string,
  ): Promise<{ backend: CloudExecutionBackend; field: CloudCredentialField; label: string }> {
    if (isHardenSandboxSecretKey(key)) {
      for (const backend of await this.deps.sandboxes.cloud.all()) {
        const field = backend.driver.credentials.find((f) => f.key === key);
        if (field) return { backend, field, label: field.label };
      }
    }
    throw notFound("No backend here asks for that credential", "unknown_secret");
  }

  /**
   * Keep a credential's value in the keychain. This computer only (the route checks it). One that
   * says where sandboxes are made is refused while this install has sandboxes there
   * (`checkScopeChange`); its runner images there are forgotten once it changes.
   */
  async setCredential(key: string, value: string, remote: boolean) {
    if (remote) throw thisComputerOnly("a backend's credentials");
    const { backend, field, label } = await this.ownerOf(key);
    const { config } = this;
    const { log } = this.deps;
    const { moves } = await checkScopeChange({ config, backend, field, next: value, log });
    await config.setCredential(key as HardenSandboxSecretKey, value);
    if (moves) forgetImages({ config, backend, field, log });
    this.deps.sandboxes.readiness.forget(backend.id);
    this.deps.log?.(`sandboxes: ${backend.driver.label}: ${label} set`);
    return this.view(remote);
  }

  /** Remove a credential from the keychain. This computer only; checked as `setCredential`. */
  async removeCredential(key: string, remote: boolean) {
    if (remote) throw thisComputerOnly("a backend's credentials");
    const { backend, field, label } = await this.ownerOf(key);
    const { config } = this;
    const { log } = this.deps;
    const { moves } = await checkScopeChange({ config, backend, field, next: null, log });
    // Its open public links close first, while the provider can still be asked to (I-C).
    await this.deps.sandboxes.publicLinks?.closeAllOn(backend.id, `its ${label} was removed`);
    await config.removeCredential(key as HardenSandboxSecretKey);
    if (moves) forgetImages({ config, backend, field, log });
    this.deps.sandboxes.readiness.forget(backend.id);
    this.deps.log?.(`sandboxes: ${backend.driver.label}: ${label} removed`);
    return this.view(remote);
  }

  /** Docker's detect and limits, and each cloud backend's state (checked once if never). */
  async status(): Promise<HardenSandboxesStatus> {
    const { sandboxes } = this.deps;
    const docker = (await sandboxes.hardenDockerStatus()) ?? {
      backend: "docker" as const,
      available: false,
      code: "detect_failed" as const,
      version: null,
      reason: "Docker sandboxes are not available in this copy",
      fix: null,
    };
    const cloud = await sandboxes.cloud.all();
    return {
      docker: { status: docker, limits: sandboxes.dockerLimits, networkPolicy: "none" },
      backends: await Promise.all(cloud.map((b) => this.backendStatus(b, "if-untested"))),
      ledger: sandboxes.ledger.db.status(),
    };
  }

  /** Check one backend now: signed in, reachable; no sandbox is made and nothing is billed. */
  async test(id: CloudBackendId): Promise<HardenSandboxBackendStatus> {
    return this.backendStatus(await this.backend(id), "now");
  }

  /** Where a backend's runner image preparation stands (§5.4). */
  async prepareStatus(id: CloudBackendId): Promise<HardenPrepareStatus> {
    return this.prepareView(await this.backend(id));
  }

  /**
   * The preparation, with which build serves the page and why it can't prepare (no runner
   * bundle), read from the same lookup the preparation uses.
   */
  private prepareView(backend: CloudExecutionBackend): HardenPrepareStatus {
    return {
      ...backend.preparation.view(),
      servedBy: { build: servingBuild(), version: HARDEN_VERSION },
      blocked: backend.driver.prepareBlocked?.() ?? null,
    };
  }

  /**
   * Prepare a backend's runner image now (or find it ready), in the background; the page polls
   * `prepareStatus`. It bills a short run on a paid backend, so it passes the readiness check and
   * the spending cap first, as a start does.
   */
  async prepare(id: CloudBackendId, remote = false): Promise<HardenPrepareStatus> {
    // It bills a builder's run: this computer only (review of C7, M5).
    if (remote) throw thisComputerOnly("preparing a backend's runner image");
    const backend = await this.backend(id);
    // Nothing is checked or billed in a build that can't make the image.
    const blocked = backend.driver.prepareBlocked?.() ?? null;
    if (blocked) throw new ServiceError(409, "runner_bundle_missing", blocked);
    const status = await this.deps.sandboxes.readiness.check(backend);
    if (!status.available) {
      const reason = [status.reason, status.fix].filter(Boolean).join(". ");
      throw new ServiceError(400, "backend_unavailable", reason || `${id} can't be used now`);
    }
    const refusal = this.deps.sandboxes.caps.refusal(backend);
    if (refusal) throw new ServiceError(409, "spending_cap", refusal);
    void backend
      .prepare((line) => this.deps.log?.(`${id}: ${line}`))
      .catch((error: unknown) => this.deps.log?.(`${id}: preparing failed: ${String(error)}`));
    return this.prepareView(backend);
  }

  /** A backend's state, with its month's spending and how many of its sandboxes run. */
  private async backendStatus(
    backend: CloudExecutionBackend,
    test: "now" | "if-untested",
  ): Promise<HardenSandboxBackendStatus> {
    const { sandboxes } = this.deps;
    return {
      ...(await sandboxes.readiness.view(backend, test)),
      spend: sandboxes.caps.spend(backend),
      running: sandboxes.capacity.runningCount(backend.id),
    };
  }

  /**
   * Book a finished run whose cost can't be bounded at the figure the person read from the
   * provider's bill (review fixes 2, F3): the way out of a month that can't be counted. This
   * computer only, and only for such a run (`ComputeLedger.settleRun`).
   */
  async settleRun(remote: boolean, req: HardenSettleRun): Promise<HardenBackendSpend> {
    if (remote) throw thisComputerOnly("entering what a run cost");
    const { sandboxes } = this.deps;
    const backend = await sandboxes.cloud.backend(req.backend);
    if (!backend) throw new ServiceError(404, "not_found", "No such backend");
    const settled = sandboxes.ledger.settleRun(req.backend, req.runId, req.amountUsd);
    if (!settled.ok) throw new ServiceError(409, "run_not_settled", settled.reason);
    this.deps.log?.(
      `sandboxes: a run of ${req.backend} was booked at $${req.amountUsd.toFixed(2)}, entered on this computer`,
    );
    return sandboxes.caps.spend(backend);
  }

  /**
   * Start a new compute ledger when the one there can't be read or is missing: the old file is
   * set aside (renamed, never deleted). This computer only; refused while the ledger reads.
   */
  startNewLedger(remote: boolean): HardenLedgerStartOver {
    if (remote) throw thisComputerOnly("starting a new compute ledger");
    const { ledger } = this.deps.sandboxes;
    if (ledger.db.status().state === "ok") {
      throw new ServiceError(409, "ledger_ok", "The compute ledger reads fine: nothing to replace");
    }
    const { readable, carried } = ledger.db.startOver(new Date(), ledger.today().month);
    return {
      ledger: ledger.db.status(),
      readable,
      carried: [...carried].map(([backend, monthUsd]) => ({
        backend,
        monthUsd: Math.round(monthUsd * 1e6) / 1e6,
      })),
    };
  }
}
