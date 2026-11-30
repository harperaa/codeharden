import {
  HARDEN_PLACEMENT_LOCKED_REASON,
  HARDEN_SANDBOX_PERSONAL_SETTINGS_NOTICE,
  type HardenPlacement,
  type HardenPlacements,
  type HardenSandboxBackendInfo,
  type HardenSandboxBackendStatus,
  type HardenSessionPlace,
} from "@codeden/contracts";

/**
 * The "Runs on" picker in the mock client (cloud sandboxes phase C3): this computer, Docker and
 * the scripted cloud backend, whose availability follows the mock Sandboxes page (turn it off,
 * remove its token, and the picker says so). The mock doesn't check the provider's sign-in, which
 * the server does; the picker's tests script every place's state themselves.
 */

const HOUR = 60 * 60_000;

/** This computer: always available. */
export const MOCK_PLACE_HERE: HardenPlacement = {
  backend: "local",
  label: "This computer",
  where: "this-computer",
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

/** Docker, running, at upstream's fixed size. */
export const MOCK_PLACE_DOCKER: HardenPlacement = {
  ...MOCK_PLACE_HERE,
  backend: "docker",
  label: "Docker",
  where: "container",
  size: { id: "fixed", vcpus: 2, memoryMb: 4096, label: "2 vCPU · 4 GB" },
};

/** The scripted cloud backend, available, with a region, a size and an hourly estimate. */
export function mockCloudPlace(
  info: Pick<HardenSandboxBackendInfo, "backend" | "label" | "capabilities">,
  over: Partial<HardenPlacement> = {},
): HardenPlacement {
  const [size] = info.capabilities.sizes;
  return {
    ...MOCK_PLACE_HERE,
    backend: info.backend,
    label: info.label,
    where: "cloud",
    region: info.capabilities.regions[0]?.id ?? null,
    size: size ?? null,
    capabilities: info.capabilities,
    network: "restricted",
    hourlyUsd: 0.21,
    ...over,
  };
}

/** The cloud place as the backend's state on the mock Sandboxes page leaves it. */
export function mockCloudPlaceFrom(
  info: HardenSandboxBackendInfo,
  status: HardenSandboxBackendStatus,
): HardenPlacement {
  const place = mockCloudPlace(info, { network: info.settings.network });
  if (status.status.available) return place;
  return {
    ...place,
    available: false,
    code: status.status.code,
    reason: status.status.reason,
    fix: status.status.fix,
    fixPage: "sandboxes",
  };
}

/** A list of places for a project (defaults: every place available, starting here). */
export function mockPlacements(
  placements: HardenPlacement[],
  over: Partial<HardenPlacements> = {},
): HardenPlacements {
  return {
    projectId: "p-storefront",
    placements,
    defaultBackend: "local",
    locked: null,
    notice: HARDEN_SANDBOX_PERSONAL_SETTINGS_NOTICE,
    ...over,
  };
}

/** The same places, locked to this computer (the orchestrator's and the PMs'). */
export function mockLockedPlacements(placements: HardenPlacement[]): HardenPlacements {
  return mockPlacements(
    placements.map((p) =>
      p.backend === "local"
        ? p
        : {
            ...p,
            available: false,
            code: "role_locked",
            reason: HARDEN_PLACEMENT_LOCKED_REASON,
            fix: null,
            fixPage: null,
          },
    ),
    { locked: HARDEN_PLACEMENT_LOCKED_REASON },
  );
}

/** A session's place (defaults: running in the scripted sandbox, 21 hours of its run left). */
export function mockSessionPlace(over: Partial<HardenSessionPlace> = {}): HardenSessionPlace {
  return {
    sessionId: "s-checkout",
    backend: "fake-sandbox",
    label: "Scripted sandboxes",
    where: "cloud",
    status: "placed",
    sandbox: "ch-5f3a9b21-c0ffee",
    state: "running",
    region: "iad1",
    sizeLabel: "2 vCPU · 4 GB",
    runStartedAt: new Date(Date.now() - 3 * HOUR).toISOString(),
    runExpiresAt: new Date(Date.now() + 21 * HOUR).toISOString(),
    costUsd: 0.31,
    costSource: "estimated",
    ...over,
  };
}

/** A session on this computer. */
export function mockSessionHere(sessionId: string): HardenSessionPlace {
  return mockSessionPlace({
    sessionId,
    backend: "local",
    label: "This computer",
    where: "this-computer",
    sandbox: null,
    state: null,
    region: null,
    sizeLabel: null,
    runStartedAt: null,
    runExpiresAt: null,
    costUsd: null,
    costSource: null,
  });
}
