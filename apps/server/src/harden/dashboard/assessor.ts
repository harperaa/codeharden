import { localDay } from "../../services/factory/policy";
import type { DashboardDeps } from "./deps";
import { changedPathsOf } from "./files";
import type { DashboardStore } from "./store";
import { BRIEF_SYSTEM, type BriefInput, briefPrompt, parseBrief } from "./summary";

/**
 * The background work behind the rows (`docs/codeharden-dashboard.md`, "Performance"): reading a
 * new head's changed files, and writing model briefs. One job at a time, with a gap between
 * jobs, file reads limited per ten minutes and briefs per local day; the page never waits on it.
 */

export interface AssessorOptions {
  /** Run `fn` after `ms`; the default is an unref'd timer. Tests drive `drain()` instead. */
  schedule?: (fn: () => void, ms: number) => void;
  fileGapMs?: number;
  briefGapMs?: number;
  /** File reads allowed per `fileWindowMs`. */
  fileReadsPerWindow?: number;
  fileWindowMs?: number;
}

interface FileJob {
  key: string;
  projectId: string;
  number: number;
  /** The head the files are wanted for; a read at another head is not stored. */
  head: string;
  /**
   * `files` (the default): the head's files, labels and sync status text. `refresh`: the pull
   * request read again into the projection, so GitHub works out whether it merges cleanly.
   */
  kind?: "files" | "refresh";
}

/** How long before the same head's labels, or its mergeability, are asked for again. */
export const REREAD_GAP_MS = 30_000;

interface BriefJob {
  itemId: string;
  hash: string;
  input: BriefInput;
}

/** After no model answered, how long until briefs are tried again. */
export const MODEL_RETRY_MS = 10 * 60_000;

const defaultSchedule = (fn: () => void, ms: number) => {
  setTimeout(fn, ms).unref?.();
};

export class Assessor {
  private readonly files = new Map<string, FileJob>();
  private readonly briefs = new Map<string, BriefJob>();
  private readonly fileReads: number[] = [];
  /** When a head's labels (or mergeability) were last asked for again, by job key. */
  private readonly rereadAt = new Map<string, number>();
  /** When the last read of a head's files finished. */
  private lastRead: string | null = null;
  private running = false;
  private scheduled = false;
  /** When the last brief call got no answer from any model; asked again after `MODEL_RETRY_MS`. */
  private modelFailedAt: number | null = null;
  /** The brief being written now (its item and hash), so it isn't queued a second time. */
  private writing: { itemId: string; hash: string } | null = null;
  /** Bumped by Refresh, per item and for all; a brief started before a bump isn't kept. */
  private readonly generations = new Map<string, number>();
  private allGeneration = 0;

  constructor(
    private readonly deps: DashboardDeps,
    private readonly store: DashboardStore,
    private readonly opts: AssessorOptions = {},
  ) {}

  /** Read this head's changed files when the turn comes (once per key). */
  wantFiles(job: FileJob): void {
    if (this.store.files(job.key) || this.files.has(job.key)) return;
    this.files.set(job.key, { ...job, kind: "files" });
    this.kick();
  }

  /**
   * Read this head's files, labels and sync status text again: they were read, but the labels or
   * the status text couldn't be (a failed read is never taken as "no labels"). At most once per
   * `REREAD_GAP_MS` per head.
   */
  wantLabels(job: FileJob): void {
    this.again(job.key, { ...job, kind: "files" });
  }

  /** Ask GitHub about this pull request again: it hasn't said whether it merges cleanly. */
  wantMergeability(job: FileJob): void {
    this.again(`refresh:${job.key}`, { ...job, kind: "refresh" });
  }

  private again(key: string, job: FileJob): void {
    if (this.files.has(key)) return;
    const now = this.deps.now().getTime();
    const last = this.rereadAt.get(key);
    if (last !== undefined && now - last < REREAD_GAP_MS) return;
    this.rereadAt.set(key, now);
    this.files.set(key, job);
    this.kick();
  }

  /** When the last read of a head's files finished (the row shows it while one waits). */
  lastFilesRead(): string | null {
    return this.lastRead;
  }

  /** Write this item's brief for this hash, unless one is cached or briefs can't be written now. */
  wantBrief(job: BriefJob): boolean {
    if (this.store.assessment(job.itemId)?.hash === job.hash) return false;
    if (this.writing?.itemId === job.itemId && this.writing.hash === job.hash) return false;
    if (this.modelStatus() !== "available") return false;
    this.briefs.set(job.itemId, job);
    this.kick();
    return true;
  }

  /** Whether this head's files are queued to be read. */
  filesPending(key: string): boolean {
    return this.files.has(key);
  }

  /** Whether a brief for this item and hash is queued or being written. */
  pending(itemId: string, hash: string): boolean {
    const writingIt = this.writing?.itemId === itemId && this.writing.hash === hash;
    return writingIt || this.briefs.get(itemId)?.hash === hash;
  }

  modelStatus(): "available" | "none" | "capped" | "off" {
    const { summaries } = this.store.settings();
    if (!summaries.enabled) return "off";
    if (this.store.usedOn(this.today()) >= summaries.dailyCap) return "capped";
    const failed =
      this.modelFailedAt !== null &&
      this.deps.now().getTime() - this.modelFailedAt < MODEL_RETRY_MS;
    if (!this.deps.modelAvailable() || failed) return "none";
    return "available";
  }

  /**
   * Switched off: every queued brief is forgotten, and one being written isn't kept, even when
   * briefs are switched on again before it finishes.
   */
  clearBriefs(): void {
    this.supersede();
  }

  /**
   * Refresh: a brief being written now for this item (or for any, without an id) is from before
   * it and isn't kept, so the next rollup asks for a fresh one.
   */
  supersede(itemId?: string): void {
    if (itemId === undefined) this.allGeneration++;
    else this.generations.set(itemId, (this.generations.get(itemId) ?? 0) + 1);
    if (itemId === undefined) this.briefs.clear();
    else this.briefs.delete(itemId);
  }

  private generation(itemId: string): string {
    return `${this.allGeneration}:${this.generations.get(itemId) ?? 0}`;
  }

  /** Run every queued job now, without the gaps (tests, and nothing else). */
  async drain(): Promise<void> {
    for (let guard = 0; guard < 10_000; guard++) {
      const ran = await this.step(true);
      if (!ran) return;
    }
  }

  private today(): string {
    return localDay(this.deps.now());
  }

  private kick(): void {
    if (this.running || this.scheduled) return;
    this.later(0);
  }

  private later(ms: number): void {
    this.scheduled = true;
    (this.opts.schedule ?? defaultSchedule)(() => {
      this.scheduled = false;
      this.step(false).then(
        (ran) => {
          if (ran)
            this.later(
              ran === "file" ? (this.opts.fileGapMs ?? 2_000) : (this.opts.briefGapMs ?? 3_000),
            );
        },
        (error: unknown) => {
          // A step that threw is logged and the queue goes on after the usual gap; the job
          // itself was already taken off the queue, so it can't loop.
          this.deps.log(`background step failed: ${(error as Error).message}`);
          this.later(this.opts.briefGapMs ?? 3_000);
        },
      );
    }, ms);
  }

  /** Run one job; returns what ran, or false when nothing could. */
  private async step(ignoreLimits: boolean): Promise<"file" | "brief" | false> {
    if (this.running) return false;
    this.running = true;
    try {
      const file = this.nextFile(ignoreLimits);
      if (file) {
        await this.readFiles(file);
        return "file";
      }
      const brief = this.briefs.values().next().value as BriefJob | undefined;
      if (!brief) return false;
      this.briefs.delete(brief.itemId);
      if (this.modelStatus() !== "available") {
        this.briefs.clear();
        return false;
      }
      // Written meanwhile (a queued copy of a brief that just finished): nothing to do.
      if (this.store.assessment(brief.itemId)?.hash === brief.hash) return "brief";
      this.writing = { itemId: brief.itemId, hash: brief.hash };
      try {
        await this.writeBrief(brief);
      } finally {
        this.writing = null;
      }
      return "brief";
    } finally {
      this.running = false;
    }
  }

  private nextFile(ignoreLimits: boolean): FileJob | undefined {
    const job = this.files.values().next().value as FileJob | undefined;
    if (!job) return undefined;
    const now = this.deps.now().getTime();
    const window = this.opts.fileWindowMs ?? 10 * 60_000;
    while (this.fileReads.length && (this.fileReads[0] ?? 0) <= now - window)
      this.fileReads.shift();
    if (!ignoreLimits && this.fileReads.length >= (this.opts.fileReadsPerWindow ?? 20)) {
      // Asked again when the oldest read leaves the window.
      this.later(Math.max(1_000, (this.fileReads[0] ?? now) + window - now));
      return undefined;
    }
    for (const [key, queued] of this.files) {
      if (queued === job) this.files.delete(key);
    }
    this.fileReads.push(now);
    return job;
  }

  private async readFiles(job: FileJob): Promise<void> {
    if (job.kind === "refresh") {
      try {
        await this.deps.refreshPr(job.projectId, job.number);
      } catch (error) {
        this.deps.log(`couldn't read #${job.number} again: ${(error as Error).message}`);
      }
      return;
    }
    try {
      const read = await this.deps.prFiles(job.projectId, job.number);
      if (read.headSha !== job.head) {
        // Pushed since it was queued: these files belong to another head. The next rollup
        // sees the new head in the projection and asks for its files.
        this.deps.log(`#${job.number} moved from ${job.head} to ${read.headSha}; files not kept`);
        return;
      }
      // A read again keeps what an earlier read of this head got and this one couldn't.
      const before = this.store.files(job.key);
      const labels = read.labels ?? before?.labels;
      const quarantine = read.quarantine !== undefined ? read.quarantine : before?.quarantine;
      const mergeMethod = read.mergeMethod ?? before?.mergeMethod;
      const defaultBranch = read.defaultBranch ?? before?.defaultBranch;
      // GitHub's own file count for this head stays known once read, so a later read without it
      // never switches the comparison off.
      const reported = read.changedFiles ?? before?.reported;
      // A foreign status seen once on this head stays seen.
      const foreign = read.quarantineForeign || before?.quarantineForeign;
      this.store.putFiles(job.key, {
        at: this.deps.now().toISOString(),
        ...changedPathsOf(read.files),
        ...(labels ? { labels } : {}),
        ...(quarantine !== undefined ? { quarantine } : {}),
        ...(foreign ? { quarantineForeign: true as const } : {}),
        ...(reported !== undefined ? { reported } : {}),
        ...(mergeMethod ? { mergeMethod } : {}),
        ...(defaultBranch ? { defaultBranch } : {}),
      });
    } catch (error) {
      this.deps.log(`couldn't read the files of #${job.number}: ${(error as Error).message}`);
    } finally {
      this.lastRead = this.deps.now().toISOString();
    }
  }

  private async writeBrief(job: BriefJob): Promise<void> {
    const day = this.today();
    const generation = this.generation(job.itemId);
    this.store.countUse(day);
    const reply = await this.deps.complete("dashboard brief", BRIEF_SYSTEM, briefPrompt(job.input));
    this.modelFailedAt = reply === null ? this.deps.now().getTime() : null;
    // No model answered: nothing is cached, so the brief is asked again once the pause after
    // a failure (`MODEL_RETRY_MS`) is over. A reply that isn't a brief is kept (as "facts"),
    // since asking again with the same input would likely get the same; Refresh asks anyway.
    if (reply === null) return;
    // Refreshed, or briefs switched off, while it was being written: not kept.
    if (this.generation(job.itemId) !== generation) return;
    if (!this.store.settings().summaries.enabled) return;
    const parsed = parseBrief(reply);
    if (!parsed) this.deps.log(`the brief for ${job.itemId} wasn't valid JSON; using the facts`);
    this.store.putAssessment(job.itemId, {
      hash: job.hash,
      at: this.deps.now().toISOString(),
      model: parsed
        ? {
            summary: parsed.summary,
            confidenceDelta: parsed.adjust.confidenceDelta,
            riskDelta: parsed.adjust.riskDelta,
            note: parsed.adjust.note,
          }
        : null,
    });
  }
}
