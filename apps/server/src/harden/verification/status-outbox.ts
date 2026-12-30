import { errorMessage } from "../../services/errors";
import type { VerificationPorts } from "./ports";
import type { VerificationRecordDb } from "./record-db";

/** How many times one status is tried again before it is given up (a tick each). */
export const STATUS_RETRIES = 30;

/** `error`: the head was never verified (its pull request merged or closed first). */
type StatusState = "pending" | "success" | "failure" | "error";

/** The run a status is about. */
type StatusRun = { projectId: string; prNumber: number; id: string; headSha: string };

/** The status of a run that is going. */
export const RUNNING_TEXT = "Verification running";

interface Undelivered {
  projectId: string;
  prNumber: number;
  runId: string;
  sha: string;
  state: StatusState;
  text: string;
  tries: number;
  /** Order of the posts: a later post of the same run replaces an earlier one, never the reverse. */
  seq: number;
}

/**
 * The `CodeHarden verification` commit status, delivered until GitHub takes it
 * (`docs/codeharden-verification-mode.md`, "The commit status"). A write that fails is kept, one
 * per run (a later state replaces an earlier one), and tried again on each tick while its run is
 * still the newest run of its pull request. Writes to one commit go one at a time, in the order
 * they were made, so an older write can't land after a newer one; a retry removes only the entry
 * it sent, so a newer state queued meanwhile stays; and when the record can't say which run is
 * newest, the entry is kept for a later tick. Each write first checks that its run is still the
 * latest run on that commit, so an ended older run never replaces a newer run's status. Kept in memory: after a restart a run that was
 * still running posts its own status again.
 */
export class StatusOutbox {
  private readonly undelivered = new Map<string, Undelivered>();
  private readonly lanes = new Map<string, Promise<unknown>>();
  /** The newest post of each run: an older one is never sent after it (a few bytes per run). */
  private readonly latest = new Map<string, number>();
  private seq = 0;
  /** Runs of projects without CI that posted nothing yet: "not verified" says nothing there. */
  private readonly withoutCi = new Set<string>();

  constructor(
    private readonly ports: VerificationPorts,
    private readonly db: VerificationRecordDb,
  ) {}

  /**
   * No CI is known for this run's project. GitHub has no neutral commit status, and a red one on
   * every pull request of a project without CI would say something is wrong: the run posts none
   * unless it reaches a result or needs a person.
   */
  noCi(run: { id: string }): void {
    this.withoutCi.add(run.id);
  }

  /** Something else reports on the run's head, so it has CI after all: its status starts now. */
  async hasCi(run: StatusRun): Promise<void> {
    if (this.withoutCi.delete(run.id)) await this.post(run, "pending", RUNNING_TEXT);
  }

  async post(run: StatusRun, state: StatusState, text: string): Promise<void> {
    if (this.withoutCi.has(run.id)) {
      if (state === "error") return;
      this.withoutCi.delete(run.id);
    }
    this.seq += 1;
    const entry: Undelivered = {
      projectId: run.projectId,
      prNumber: run.prNumber,
      runId: run.id,
      sha: run.headSha,
      state,
      text,
      tries: 0,
      seq: this.seq,
    };
    this.latest.set(run.id, entry.seq);
    // A newer post supersedes whatever of this run is still waiting.
    if ((this.undelivered.get(run.id)?.seq ?? 0) < entry.seq) this.undelivered.delete(run.id);
    if (await this.send(entry)) return;
    const queued = this.undelivered.get(run.id);
    if (!queued || queued.seq < entry.seq) this.undelivered.set(run.id, entry);
  }

  /** Try every undelivered status once more; one whose run is known not to be the newest is dropped. */
  async retry(): Promise<void> {
    for (const entry of [...this.undelivered.values()]) {
      // Replaced or delivered while an earlier entry was being sent.
      if (this.undelivered.get(entry.runId) !== entry) continue;
      const newest = this.isNewest(entry);
      // The record couldn't say: kept, and asked again next tick.
      if (newest === null) continue;
      if (!newest) {
        this.removeIfSame(entry);
        continue;
      }
      entry.tries += 1;
      if (await this.send(entry)) this.removeIfSame(entry);
      else if (entry.tries >= STATUS_RETRIES) {
        this.removeIfSame(entry);
        this.ports.log(`verification: gave up the status on ${entry.sha.slice(0, 7)}`);
      }
    }
  }

  /** Statuses still waiting (for tests and the record's view). */
  pending(): number {
    return this.undelivered.size;
  }

  private removeIfSame(entry: Undelivered): void {
    if (this.undelivered.get(entry.runId) === entry) this.undelivered.delete(entry.runId);
  }

  /** True or false from the record; null when the record can't be read now. */
  private isNewest(entry: Undelivered): boolean | null {
    try {
      const runs = this.db.runs({ projectId: entry.projectId, prNumber: entry.prNumber });
      return runs.at(-1)?.id === entry.runId;
    } catch {
      return null;
    }
  }

  /**
   * Whether the entry's run is still the latest run of its pull request on its commit; null when
   * the record can't be read now. A newer run on the same commit owns the status from its start.
   */
  private isLatestOnHead(entry: Undelivered): boolean | null {
    try {
      const runs = this.db.runs({ projectId: entry.projectId, prNumber: entry.prNumber });
      return runs.filter((r) => r.headSha === entry.sha).at(-1)?.id === entry.runId;
    } catch {
      return null;
    }
  }

  /** One write, after every earlier write to the same commit has ended. */
  private send(entry: Undelivered): Promise<boolean> {
    const lane = `${entry.projectId}:${entry.sha}`;
    const before = this.lanes.get(lane) ?? Promise.resolve();
    const mine = before.then(() => this.write(entry));
    this.lanes.set(lane, mine);
    void mine.then(() => {
      if (this.lanes.get(lane) === mine) this.lanes.delete(lane);
    });
    return mine;
  }

  private async write(entry: Undelivered): Promise<boolean> {
    // A newer post of this run was made while this one waited its turn: this one isn't sent.
    if ((this.latest.get(entry.runId) ?? 0) > entry.seq) return true;
    // Asked here, in the commit's lane, right before the write: an older run that ended while a
    // newer run on the same commit started (`finish` lets the run go before it posts) never
    // overwrites the newer run's status. A record that can't be read sends nothing; kept queued.
    const latest = this.isLatestOnHead(entry);
    if (latest === null) return false;
    if (!latest) return true;
    try {
      await this.ports.github.postStatus(entry.projectId, entry.sha, entry.state, entry.text);
      return true;
    } catch (error) {
      this.ports.log(`verification: status on ${entry.sha.slice(0, 7)}: ${errorMessage(error)}`);
      return false;
    }
  }
}
