import { errorMessage } from "../../services/errors";
import type { VerificationPorts } from "./ports";
import type { VerificationRecordDb } from "./record-db";

/** How many times one status is tried again before it is given up (a tick each). */
export const STATUS_RETRIES = 30;

type StatusState = "pending" | "success" | "failure";

interface Undelivered {
  projectId: string;
  prNumber: number;
  runId: string;
  sha: string;
  state: StatusState;
  text: string;
  tries: number;
}

/**
 * The `CodeHarden verification` commit status, delivered until GitHub takes it
 * (`docs/codeharden-verification-mode.md`, "The commit status"). A write that fails is kept, one
 * per run (a later state replaces an earlier one), and tried again on each tick while its run is
 * still the newest run of its pull request; a newer run's status is never overwritten. Kept in
 * memory: after a restart a run that was still running posts its own status again.
 */
export class StatusOutbox {
  private readonly undelivered = new Map<string, Undelivered>();

  constructor(
    private readonly ports: VerificationPorts,
    private readonly db: VerificationRecordDb,
  ) {}

  async post(
    run: { projectId: string; prNumber: number; id: string; headSha: string },
    state: StatusState,
    text: string,
  ): Promise<void> {
    const entry: Undelivered = {
      projectId: run.projectId,
      prNumber: run.prNumber,
      runId: run.id,
      sha: run.headSha,
      state,
      text,
      tries: 0,
    };
    this.undelivered.delete(run.id);
    if (!(await this.send(entry))) this.undelivered.set(run.id, entry);
  }

  /** Try every undelivered status once more; one whose run isn't the newest is dropped. */
  async retry(): Promise<void> {
    for (const [runId, entry] of [...this.undelivered]) {
      if (!this.isNewest(entry)) {
        this.undelivered.delete(runId);
        continue;
      }
      entry.tries += 1;
      if (await this.send(entry)) this.undelivered.delete(runId);
      else if (entry.tries >= STATUS_RETRIES) {
        this.undelivered.delete(runId);
        this.ports.log(`verification: gave up the status on ${entry.sha.slice(0, 7)}`);
      }
    }
  }

  /** Statuses still waiting (for tests and the record's view). */
  pending(): number {
    return this.undelivered.size;
  }

  private isNewest(entry: Undelivered): boolean {
    try {
      const runs = this.db.runs({ projectId: entry.projectId, prNumber: entry.prNumber });
      return runs.at(-1)?.id === entry.runId;
    } catch {
      return false;
    }
  }

  private async send(entry: Undelivered): Promise<boolean> {
    try {
      await this.ports.github.postStatus(entry.projectId, entry.sha, entry.state, entry.text);
      return true;
    } catch (error) {
      this.ports.log(`verification: status on ${entry.sha.slice(0, 7)}: ${errorMessage(error)}`);
      return false;
    }
  }
}
