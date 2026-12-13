import { statfsSync, statSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { Worker } from "node:worker_threads";

/**
 * The database of a "Copy of my setup" home (`docs/codeharden-prod-preview.md`, "Copy of my
 * setup"). The installed database is opened read-only and copied with `VACUUM INTO`, SQLite's
 * own consistent snapshot of a live WAL database; everything after that happens in the copy.
 * The work runs in a worker thread, so the installed app keeps answering while a large database
 * is copied.
 */

/**
 * Tables the copy keeps (the rest are emptied): the projects and their migration history, the
 * automations' definitions and their schedule state (paused below), and GitHub's synced issues
 * and pull requests with the sync's cursor. Sessions, their runners, transcripts, checkpoints,
 * the event log, factory state, inbox, notices, tokens and usage stay out. A table added later is
 * emptied unless listed here.
 */
export const KEPT_TABLES: readonly string[] = [
  "__drizzle_migrations",
  "projects",
  "automations",
  "automation_schedules",
  "automation_projects",
  "github_issues",
  "github_prs",
  "github_sync_state",
];

/** What a copy changed, for the log and the tests. */
export interface CopiedDb {
  projects: number;
  automations: number;
  emptied: string[];
}

/** What the worker is given: plain data only. */
export interface CopyDbInput {
  source: string;
  target: string;
  now: string;
  /** Every project's folder in the copy, and whether it is archived there. */
  placements: Record<string, { path: string; archive: boolean }>;
  /** The folder a project without a placement points at (`<prefix><id>-not-copied`). */
  missingPrefix: string;
}

/**
 * The job, as the worker runs it: plain JavaScript in a string, so no bundler can rename what it
 * needs. It never writes to `source` (read-only connection); `target` must not exist.
 * - every table outside `KEPT_TABLES` emptied (a virtual table through its own `DELETE`, its
 *   shadow tables left to it);
 * - every project in manual mode (the factory off), placed where `placements` says, its
 *   automation switch off, and every automation schedule paused with no next run;
 * - pull requests no longer linked to a session (none is copied).
 */
const JOB = `
const { workerData: input, parentPort } = require("node:worker_threads");
const { DatabaseSync } = require("node:sqlite");
const { existsSync } = require("node:fs");
const KEPT = new Set(${JSON.stringify(KEPT_TABLES)});
const ident = (name) => '"' + String(name).replaceAll('"', '""') + '"';
try {
  if (existsSync(input.target)) throw new Error(input.target + " exists already");
  const source = new DatabaseSync(input.source, { readOnly: true });
  try { source.prepare("VACUUM INTO ?").run(input.target); } finally { source.close(); }
  const db = new DatabaseSync(input.target);
  try {
    const tables = db.prepare("SELECT name, sql FROM sqlite_master WHERE type = 'table'").all()
      .map((row) => ({ name: String(row.name), sql: String(row.sql ?? "") }));
    const virtual = tables.filter((t) => /^CREATE VIRTUAL TABLE/i.test(t.sql)).map((t) => t.name);
    const shadow = (name) => virtual.some((v) => name.startsWith(v + "_"));
    const emptied = [];
    db.exec("BEGIN");
    try {
      for (const { name } of tables) {
        if (KEPT.has(name) || name.startsWith("sqlite_") || shadow(name)) continue;
        db.exec("DELETE FROM " + ident(name));
        emptied.push(name);
      }
      const projects = db.prepare("SELECT id FROM projects").all();
      const setProject = db.prepare(
        "UPDATE projects SET path = ?, autonomy_mode = 'manual', archived_at = CASE WHEN ? THEN COALESCE(archived_at, ?) ELSE archived_at END, updated_at = ? WHERE id = ?",
      );
      const switchOff = db.prepare(
        "INSERT OR REPLACE INTO automation_projects (project_id, enabled, updated_at) VALUES (?, 0, ?)",
      );
      for (const row of projects) {
        const id = String(row.id);
        const placed = input.placements[id] ?? { path: input.missingPrefix + id + "-not-copied", archive: true };
        setProject.run(placed.path, placed.archive ? 1 : 0, input.now, input.now, id);
        switchOff.run(id, input.now);
      }
      db.prepare("UPDATE automation_schedules SET paused = 1, next_run_at = NULL, skip_at = NULL, updated_at = ?").run(input.now);
      db.exec("UPDATE github_prs SET session_id = NULL");
      db.exec("COMMIT");
    } catch (error) {
      db.exec("ROLLBACK");
      throw error;
    }
    db.exec("VACUUM");
    const count = (table) => Number(db.prepare("SELECT COUNT(*) AS n FROM " + ident(table)).get()?.n ?? 0);
    parentPort.postMessage({ ok: true, result: { projects: count("projects"), automations: count("automations"), emptied } });
  } finally {
    db.close();
  }
} catch (error) {
  parentPort.postMessage({ ok: false, error: error && error.message ? error.message : String(error) });
}
`;

/** Snapshot, trim and vacuum the copy in a worker thread; rejects with the reason. */
export function copyDatabase(input: CopyDbInput): Promise<CopiedDb> {
  return new Promise((resolve, reject) => {
    const worker = new Worker(JOB, { eval: true, workerData: input });
    let answered = false;
    worker.once("message", (message: { ok: boolean; result?: CopiedDb; error?: string }) => {
      answered = true;
      if (message.ok && message.result) resolve(message.result);
      else reject(new Error(message.error ?? "the database couldn't be copied"));
    });
    worker.once("error", (error) => {
      answered = true;
      reject(error);
    });
    worker.once("exit", (code) => {
      if (!answered) reject(new Error(`the copy's worker ended with code ${code}`));
    });
  });
}

/** The projects of a database, read-only: what the copy clones (a small read). */
export function listProjects(
  file: string,
): Array<{ id: string; slug: string; path: string; isGitRepo: boolean; archived: boolean }> {
  const db = new DatabaseSync(file, { readOnly: true });
  try {
    return db
      .prepare("SELECT id, slug, path, is_git_repo, archived_at FROM projects")
      .all()
      .map((row) => ({
        id: String(row.id),
        slug: String(row.slug),
        path: String(row.path),
        isGitRepo: Number(row.is_git_repo) === 1,
        archived: row.archived_at !== null,
      }));
  } finally {
    db.close();
  }
}

const MB = 1024 * 1024;

/**
 * Why there isn't room for a copy, or null: `VACUUM INTO` writes the whole database once and the
 * second `VACUUM` needs about as much again, so twice the database (with its WAL) and 256 MB to
 * spare must be free where the copy goes. Clones of the projects come on top of that.
 */
export function diskRefusal(
  dbFile: string,
  where: string,
  freeBytes: (where: string) => number = (dir) => {
    const fs = statfsSync(dir);
    return Number(fs.bavail) * Number(fs.bsize);
  },
): string | null {
  let size = 0;
  for (const file of [dbFile, `${dbFile}-wal`]) {
    try {
      size += statSync(file).size;
    } catch {
      // No WAL: nothing to add.
    }
  }
  let free: number;
  try {
    free = freeBytes(where);
  } catch {
    return null;
  }
  const needed = size * 2 + 256 * MB;
  if (free >= needed) return null;
  return `A copy needs about ${Math.ceil(needed / MB)} MB free on this disk, and ${Math.floor(free / MB)} MB are.`;
}
