import { existsSync, readFileSync, renameSync } from "node:fs";
import { join } from "node:path";
import { VerificationProjectSettings, VerificationSettingsFile } from "@codeden/contracts";
import { errorMessage } from "../../services/errors";
import { writeJsonAtomic } from "../sandboxes/atomic-file";

/** Verification's settings file in the server's home (design §6). */
export const VERIFICATION_SETTINGS_FILE = "harden-verification.json";

const empty = (): VerificationSettingsFile => ({ version: 1, projects: {} });

/**
 * `<home>/harden-verification.json`: each project's verification settings, small and replaced
 * whole with `writeJsonAtomic`. Missing: every project at its defaults (mode off). Unreadable:
 * the defaults, with `problem()` saying why; the file is left as it is until the next change,
 * which first sets it aside as `.corrupt-<time>` so nothing a person wrote is lost.
 *
 * One store per server process, as with the Dashboard's settings file: it caches the file and
 * writes it whole, so two stores on the same home would overwrite each other's changes.
 */
export class VerificationSettingsStore {
  readonly file: string;
  private cache: VerificationSettingsFile | null = null;
  private unreadable: string | null = null;

  constructor(home: string) {
    this.file = join(home, VERIFICATION_SETTINGS_FILE);
  }

  /** Why the file couldn't be read, or null. */
  problem(): string | null {
    this.read();
    return this.unreadable;
  }

  /** The whole file, with every default applied. */
  read(): VerificationSettingsFile {
    if (this.cache) return this.cache;
    this.unreadable = null;
    if (!existsSync(this.file)) {
      this.cache = empty();
      return this.cache;
    }
    try {
      this.cache = VerificationSettingsFile.parse(JSON.parse(readFileSync(this.file, "utf8")));
    } catch (error) {
      this.unreadable = `${VERIFICATION_SETTINGS_FILE} can't be read (${errorMessage(error)}); the defaults apply`;
      this.cache = empty();
    }
    return this.cache;
  }

  /** One project's settings, at their defaults when it has none. */
  project(projectId: string): VerificationProjectSettings {
    const projects = this.read().projects;
    return Object.hasOwn(projects, projectId)
      ? (projects[projectId] as VerificationProjectSettings)
      : VerificationProjectSettings.parse({});
  }

  /** Replace one project's settings (validated) and write the file whole. */
  setProject(projectId: string, settings: VerificationProjectSettings, now = new Date()): void {
    const parsed = VerificationProjectSettings.parse(settings);
    const current = this.read();
    if (this.unreadable !== null && existsSync(this.file)) {
      renameSync(this.file, `${this.file}.corrupt-${now.toISOString().replace(/[:.]/g, "-")}`);
    }
    const next: VerificationSettingsFile = {
      version: 1,
      projects: { ...current.projects, [projectId]: parsed },
    };
    writeJsonAtomic(this.file, next);
    this.cache = next;
    this.unreadable = null;
  }
}
