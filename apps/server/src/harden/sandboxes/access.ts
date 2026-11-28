import {
  type CloudBackendId,
  type CloudBackendSettings,
  type HardenSandboxProjectSettings,
  NO_SANDBOX_PROJECT_SETTINGS,
  type SetHardenSandboxesSettings,
} from "@codeden/contracts";

/** A limit was raised: a higher figure, or none where there was one (null is no limit). */
function raised(was: number | null, now: number | null): boolean {
  if (was === null) return false;
  return now === null || now > was;
}

/** The settings as they are, which a request is compared with. */
export interface SettingsBefore {
  backend(id: CloudBackendId): CloudBackendSettings;
  project(id: string): HardenSandboxProjectSettings;
}

/**
 * What a request would loosen that only this computer may (`docs/codeharden-cloud-sandboxes.md`
 * §7, §9.4): turning a backend on, opening its network, adding a host to its list, opening a
 * project's network or turning a project's install scripts on (or back to a default that may be
 * either). Another device can change everything else, and can make any of these stricter.
 * Empty when the request loosens nothing.
 */
export function loosenedSettings(
  before: SettingsBefore,
  next: SetHardenSandboxesSettings,
  labelOf: (id: CloudBackendId) => string,
): string[] {
  const found: string[] = [];
  for (const [id, settings] of Object.entries(next.backends) as [
    CloudBackendId,
    CloudBackendSettings,
  ][]) {
    const was = before.backend(id);
    const label = labelOf(id);
    if (settings.enabled && !was.enabled) found.push(`turning ${label} on`);
    if (settings.network === "open" && was.network !== "open") {
      found.push(`opening ${label}'s network`);
    }
    if (settings.extraHosts.some((host) => !was.extraHosts.includes(host))) {
      found.push(`adding hosts to ${label}'s network list`);
    }
    if (raised(was.monthlyCapUsd, settings.monthlyCapUsd)) {
      found.push(`raising ${label}'s monthly spending cap`);
    }
    if (raised(was.hourlyWarnUsd, settings.hourlyWarnUsd)) {
      found.push(`raising ${label}'s hourly cost warning`);
    }
  }
  for (const [projectId, now] of Object.entries(next.projects)) {
    const was = before.project(projectId);
    if (now.network !== was.network && now.network !== "restricted") {
      found.push("opening a project's network");
    }
    if (now.installScripts !== was.installScripts && now.installScripts !== "off") {
      found.push("turning a project's install scripts on");
    }
  }
  return found;
}

/**
 * The request with every project it leaves out named explicitly, with no overrides: a project
 * left out loses its overrides, so it is compared like one sent back to the defaults.
 */
export function droppedProjects(
  current: Record<string, HardenSandboxProjectSettings>,
  next: SetHardenSandboxesSettings,
): SetHardenSandboxesSettings {
  const projects = { ...next.projects };
  for (const projectId of Object.keys(current)) {
    projects[projectId] ??= NO_SANDBOX_PROJECT_SETTINGS;
  }
  return { ...next, projects };
}
