import { chmodSync } from "node:fs";
import { join } from "node:path";
import { HardenSessionPlacementsFile, type ProjectExecutionBackend } from "@codeden/contracts";
import { readJsonFile, writeJsonFile } from "../../json-file";

/** The file's name in the server's home. */
export const HARDEN_SESSION_PLACEMENTS_FILE = "harden-session-placements.json";

/**
 * `<home>/harden-session-placements.json` (`docs/codeharden-cloud-sandboxes.md` §8): the place
 * each session chose with the "Runs on" picker, kept so its start, a start that is retried after
 * a failure, a queued start and a server restart all run it there. A session not listed follows
 * its project's `execution.backend`, as upstream's sessions do. Only the server reads and writes
 * it (mode 0600); it holds session ids and backend ids, nothing else. A file this build can't
 * read counts as empty: those sessions follow their projects again.
 */
export class HardenSessionPlacements {
  readonly file: string;
  private sessions: Map<string, ProjectExecutionBackend>;

  constructor(home: string, log?: (message: string) => void) {
    this.file = join(home, HARDEN_SESSION_PLACEMENTS_FILE);
    const raw = readJsonFile(this.file);
    const parsed = HardenSessionPlacementsFile.safeParse(raw);
    if (raw !== undefined && !parsed.success) {
      log?.(
        `sandboxes: ${HARDEN_SESSION_PLACEMENTS_FILE} couldn't be read; sessions follow their projects`,
      );
    }
    this.sessions = new Map(parsed.success ? Object.entries(parsed.data.sessions) : []);
  }

  /** Where the session chose to run; undefined when it follows its project. */
  get(sessionId: string): ProjectExecutionBackend | undefined {
    return this.sessions.get(sessionId);
  }

  /** Keep the place a session was started with. */
  set(sessionId: string, backend: ProjectExecutionBackend): void {
    if (this.sessions.get(sessionId) === backend) return;
    this.sessions.set(sessionId, backend);
    this.write();
  }

  /** Forget the sessions `keep` doesn't know any more (they were deleted). */
  prune(keep: (sessionId: string) => boolean): void {
    const before = this.sessions.size;
    for (const id of [...this.sessions.keys()]) if (!keep(id)) this.sessions.delete(id);
    if (this.sessions.size !== before) this.write();
  }

  private write(): void {
    const value: HardenSessionPlacementsFile = {
      version: 1,
      sessions: Object.fromEntries(this.sessions),
    };
    writeJsonFile(this.file, value, 0o600);
    try {
      chmodSync(this.file, 0o600);
    } catch {
      // Windows: the profile's own access rules apply.
    }
  }
}
