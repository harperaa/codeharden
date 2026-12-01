import { existsSync, readFileSync, renameSync } from "node:fs";
import { DashboardMergeMethod, DashboardSettings, DashboardSummary } from "@codeden/contracts";
import { z } from "zod";
import { writeJsonFile } from "../../json-file";

/**
 * The Dashboard's own file, `<home>/harden-dashboard.json` (`docs/codeharden-dashboard.md`,
 * "History and storage"): settings, today's count of model briefs, the cached model part of each
 * item's assessment, changed-file lists by head, and the trend's daily snapshots. No database
 * table: the fork keeps out of upstream's migrations. Missing: empty. Unreadable: set aside as
 * `.corrupt-<time>` and started empty, and `status()` says so; the page still loads.
 */

/** The model's part of an assessment, cached against the item's content hash. */
const StoredModelPart = z.object({
  summary: DashboardSummary,
  confidenceDelta: z.int(),
  riskDelta: z.int(),
  note: z.string().nullable(),
});
export type StoredModelPart = z.infer<typeof StoredModelPart>;

const StoredAssessment = z.object({
  hash: z.string(),
  at: z.string(),
  model: StoredModelPart.nullable(),
});
export type StoredAssessment = z.infer<typeof StoredAssessment>;

/** A head's changed files, compact. */
const StoredFiles = z.object({
  at: z.string(),
  additions: z.int().nonnegative(),
  deletions: z.int().nonnegative(),
  changedFiles: z.int().nonnegative(),
  /** Every path the change touches (renames' old paths too), at most `FILE_PATHS_MAX`. */
  paths: z.array(z.string()),
  truncated: z.boolean(),
  /**
   * The pull request's labels when its files were read (a `sync-*` label marks an upstream
   * sync); absent when they couldn't be read.
   */
  labels: z.array(z.string().max(100)).max(100).optional(),
  /**
   * The "Sync quarantine" status's text on this head when it was read (it says whether the
   * quarantine applies, which a pass alone doesn't); null when the head had no such status;
   * absent when it couldn't be read.
   */
  quarantine: z.string().max(300).nullable().optional(),
  /**
   * The head has a "Sync quarantine" status posted by someone other than the GitHub Actions app,
   * which isn't the sync rule's and isn't believed.
   */
  quarantineForeign: z.literal(true).optional(),
  /** GitHub's own count of the head's changed files, to compare with the list read. */
  reported: z.int().nonnegative().optional(),
  /** How the repository lets a merge land, merge commit preferred (absent: not read). */
  mergeMethod: DashboardMergeMethod.optional(),
  /** The repository's default branch as GitHub answered it (absent: not read). */
  defaultBranch: z.string().min(1).max(255).optional(),
});
export type StoredFiles = z.infer<typeof StoredFiles>;

const n = z.int().nonnegative();
/** A day's counts; `issues` is absent from snapshots stored before it was counted (a gap). */
const Counts = z.object({
  openPrs: n,
  blockers: n,
  questions: n,
  approvals: n,
  issues: n.optional(),
});
export type DashboardCounts = z.infer<typeof Counts>;

const StoredSnapshot = z.object({
  day: z.string(),
  projectId: z.string(),
  at: z.string(),
  counts: Counts,
});
export type StoredSnapshot = z.infer<typeof StoredSnapshot>;

const FileShape = z.object({
  version: z.literal(1),
  settings: DashboardSettings.prefault({}),
  usage: z.object({ day: z.string(), count: z.int().nonnegative() }).nullable().default(null),
  assessments: z.record(z.string(), StoredAssessment).default({}),
  files: z.record(z.string(), StoredFiles).default({}),
  snapshots: z.array(StoredSnapshot).default([]),
});
type FileShape = z.infer<typeof FileShape>;

export const FILE_PATHS_MAX = 1000;
/** The most cached assessments and file lists kept (the most recent). */
export const CACHE_MAX = 600;
/** Days of snapshots kept. */
export const SNAPSHOT_DAYS_KEPT = 120;

const empty = (): FileShape => FileShape.parse({ version: 1 });

export class DashboardStore {
  private data: FileShape | null = null;
  private problem: string | null = null;

  constructor(
    private readonly file: string,
    private readonly log: (message: string) => void = () => {},
  ) {}

  /** Whether the file could be read, and what it means when it couldn't. */
  status(): { ok: boolean; message: string | null } {
    this.read();
    return { ok: this.problem === null, message: this.problem };
  }

  settings(): DashboardSettings {
    return this.read().settings;
  }

  /** Save new settings; when they can't be written, the old ones stay and this throws. */
  setSettings(settings: DashboardSettings): DashboardSettings {
    const data = this.read();
    const before = data.settings;
    data.settings = DashboardSettings.parse(settings);
    if (!this.save()) {
      data.settings = before;
      throw new Error("The dashboard's settings couldn't be saved; nothing changed.");
    }
    return data.settings;
  }

  /** Model briefs written on `day` (a local day, `YYYY-MM-DD`). */
  usedOn(day: string): number {
    const usage = this.read().usage;
    return usage?.day === day ? usage.count : 0;
  }

  countUse(day: string): void {
    const data = this.read();
    data.usage = { day, count: this.usedOn(day) + 1 };
    this.save();
  }

  assessment(itemId: string): StoredAssessment | null {
    return this.read().assessments[itemId] ?? null;
  }

  putAssessment(itemId: string, value: StoredAssessment): void {
    const data = this.read();
    data.assessments[itemId] = value;
    data.assessments = newest(data.assessments);
    this.save();
  }

  /** Forget one item's cached brief, or every one; returns how many were forgotten. */
  forget(itemId?: string): number {
    const data = this.read();
    const before = Object.keys(data.assessments).length;
    if (itemId) delete data.assessments[itemId];
    else data.assessments = {};
    this.save();
    return before - Object.keys(data.assessments).length;
  }

  files(key: string): StoredFiles | null {
    return this.read().files[key] ?? null;
  }

  putFiles(key: string, value: StoredFiles): void {
    const data = this.read();
    data.files[key] = value;
    data.files = newest(data.files);
    this.save();
  }

  snapshots(): StoredSnapshot[] {
    return this.read().snapshots;
  }

  /** Record a project's counts for a day: the last one of the day wins. */
  putSnapshots(
    day: string,
    at: string,
    rows: Array<{ projectId: string; counts: DashboardCounts }>,
  ): void {
    const data = this.read();
    const kept = data.snapshots.filter(
      (s) => !(s.day === day && rows.some((r) => r.projectId === s.projectId)),
    );
    const added = rows.map((r) => ({ day, projectId: r.projectId, at, counts: r.counts }));
    const days = [...new Set([...kept, ...added].map((s) => s.day))].sort();
    const from = days[Math.max(0, days.length - SNAPSHOT_DAYS_KEPT)] ?? day;
    data.snapshots = [...kept, ...added].filter((s) => s.day >= from);
    this.save();
  }

  private read(): FileShape {
    if (this.data) return this.data;
    if (!existsSync(this.file)) {
      this.data = empty();
      return this.data;
    }
    try {
      this.data = FileShape.parse(JSON.parse(readFileSync(this.file, "utf8")));
    } catch (error) {
      const aside = `${this.file}.corrupt-${Date.now()}`;
      try {
        renameSync(this.file, aside);
      } catch {
        // Left where it is; the next save replaces it.
      }
      this.problem =
        "The dashboard's saved state couldn't be read, so it started empty: the trend's snapshots and cached briefs from before are not shown.";
      this.log(`couldn't read ${this.file} (${(error as Error).message}); set aside as ${aside}`);
      this.data = empty();
    }
    return this.data;
  }

  /** Write the file; false (and the problem noted) when it couldn't be written. */
  private save(): boolean {
    try {
      writeJsonFile(this.file, this.read());
      return true;
    } catch (error) {
      this.problem = "The dashboard's state couldn't be saved; it is kept until the app restarts.";
      this.log(`couldn't write ${this.file}: ${(error as Error).message}`);
      return false;
    }
  }
}

/** The `CACHE_MAX` entries with the latest `at`. */
function newest<T extends { at: string }>(record: Record<string, T>): Record<string, T> {
  const entries = Object.entries(record);
  if (entries.length <= CACHE_MAX) return record;
  entries.sort((a, b) => (a[1].at < b[1].at ? 1 : a[1].at > b[1].at ? -1 : 0));
  return Object.fromEntries(entries.slice(0, CACHE_MAX));
}
