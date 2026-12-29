import { chmodSync } from "node:fs";
import { join } from "node:path";
import {
  type CloudBackendId,
  type CloudBackendSettings,
  type CloudRunnerSnapshot,
  defaultCloudBackendSettings,
  defaultHardenSandboxesSettings,
  HardenSandboxesSettings,
  type HardenSandboxProjectSettings,
  NO_SANDBOX_PROJECT_SETTINGS,
  type SetHardenSandboxesSettings,
} from "@codeden/contracts";
import { readJsonFile, writeJsonFile } from "../../json-file";

/** The settings file's name in the server's home. */
export const HARDEN_SANDBOXES_FILE = "harden-sandboxes.json";

/**
 * `<home>/harden-sandboxes.json` (`docs/codeharden-cloud-sandboxes.md` §7): what a person set
 * on the Sandboxes page, and the runner snapshots the server prepared. Only the server reads
 * and writes it (mode 0600); it holds no credential, which live only in the keychain. A file
 * this build can't read counts as never set: every backend is then at its defaults, so a
 * backend that bills an account stays off.
 */
export class HardenSandboxesStore {
  readonly file: string;
  private value: HardenSandboxesSettings;

  constructor(home: string, log?: (message: string) => void) {
    this.file = join(home, HARDEN_SANDBOXES_FILE);
    const raw = readJsonFile(this.file);
    const parsed = HardenSandboxesSettings.safeParse(raw);
    if (raw !== undefined && !parsed.success) {
      log?.(`sandboxes: ${HARDEN_SANDBOXES_FILE} couldn't be read; using the defaults`);
    }
    this.value = parsed.success ? parsed.data : defaultHardenSandboxesSettings();
  }

  get(): HardenSandboxesSettings {
    return this.value;
  }

  /** A backend's settings, or its defaults (`defaultEnabled` is its driver's). */
  backend(id: CloudBackendId, defaultEnabled: boolean): CloudBackendSettings {
    return this.value.backends[id] ?? defaultCloudBackendSettings(defaultEnabled);
  }

  /** A project's overrides; none set gives nulls. */
  project(projectId: string): HardenSandboxProjectSettings {
    return this.value.projects[projectId] ?? NO_SANDBOX_PROJECT_SETTINGS;
  }

  /** The runner snapshots a backend prepared, newest first. */
  snapshots(id: CloudBackendId): CloudRunnerSnapshot[] {
    return this.value.snapshots[id] ?? [];
  }

  /**
   * Store what the page sent: the backends it names replace theirs (one left out keeps what it
   * has); the projects replace every project's overrides, and one without any is left out.
   */
  save(next: SetHardenSandboxesSettings): HardenSandboxesSettings {
    const projects = Object.fromEntries(
      Object.entries(next.projects).filter(
        ([, p]) => p.network !== null || p.installScripts !== null,
      ),
    );
    this.value = HardenSandboxesSettings.parse({
      ...this.value,
      defaultBackend: next.defaultBackend,
      backends: { ...this.value.backends, ...next.backends },
      projects,
    });
    this.write();
    return this.value;
  }

  /** Record a snapshot a backend just prepared (the server's own write, never a request's). */
  addSnapshot(id: CloudBackendId, snapshot: CloudRunnerSnapshot): void {
    this.value = HardenSandboxesSettings.parse({
      ...this.value,
      snapshots: { ...this.value.snapshots, [id]: [snapshot, ...this.snapshots(id)] },
    });
    this.write();
  }

  /** Replace a backend's snapshot list (one per region: the driver drops the one it replaced). */
  setSnapshots(id: CloudBackendId, snapshots: CloudRunnerSnapshot[]): void {
    this.value = HardenSandboxesSettings.parse({
      ...this.value,
      snapshots: { ...this.value.snapshots, [id]: snapshots },
    });
    this.write();
  }

  private write(): void {
    writeJsonFile(this.file, this.value, 0o600);
    try {
      chmodSync(this.file, 0o600);
    } catch {
      // Windows: the profile's own access rules apply.
    }
  }
}
