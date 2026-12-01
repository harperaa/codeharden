import { existsSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";

/**
 * The database of a "Copy of my setup" home (`docs/codeharden-prod-preview.md`, "Copy of my
 * setup"). The installed database is opened read-only and copied with `VACUUM INTO`, SQLite's
 * own consistent snapshot of a live WAL database; everything after that happens in the copy.
 */

/**
 * Tables the copy keeps (the rest are emptied): the projects and their migration history, the
 * automations' definitions and their schedule state (paused below), and GitHub's synced issues
 * and pull requests with the sync's cursor, so the preview's first sync is not a flood of "new"
 * issues. Sessions, their runners, transcripts, checkpoints, the event log, factory state,
 * inbox, notices, tokens and usage stay out. A table added later is emptied unless listed here.
 */
export const KEPT_TABLES: ReadonlySet<string> = new Set([
  "__drizzle_migrations",
  "projects",
  "automations",
  "automation_schedules",
  "automation_projects",
  "github_issues",
  "github_prs",
  "github_sync_state",
]);

/** What a copy changed, for the dialog and the log. */
export interface CopiedDb {
  projects: number;
  automations: number;
  emptied: string[];
}

/** Snapshot `source` into `target` (which must not exist) without writing to `source`. */
export function snapshotDatabase(source: string, target: string): void {
  if (existsSync(target)) throw new Error(`${target} exists already`);
  const db = new DatabaseSync(source, { readOnly: true });
  try {
    db.prepare("VACUUM INTO ?").run(target);
  } finally {
    db.close();
  }
}

/** Quote an SQL name. */
const ident = (name: string) => `"${name.replaceAll('"', '""')}"`;

/**
 * Make the copy safe to open beside the installed instance:
 * - every table outside `KEPT_TABLES` emptied (a virtual table through its own `DELETE`, its
 *   shadow tables left to it);
 * - every project in manual mode (the factory off), its automation switch off, and every
 *   automation schedule paused with no next run;
 * - pull requests no longer linked to a session (none is copied);
 * - `projectPath(id, path)` decides each project's folder in the copy (its clone, or a folder
 *   that doesn't exist), and `archive` the projects that get no clone.
 */
export function trimCopy(
  file: string,
  opts: { now: string; projectPath: (id: string) => { path: string; archive: boolean } },
): CopiedDb {
  const db = new DatabaseSync(file);
  try {
    const tables = db
      .prepare("SELECT name, sql FROM sqlite_master WHERE type = 'table'")
      .all()
      .map((row) => ({ name: String(row.name), sql: String(row.sql ?? "") }));
    const virtual = tables.filter((t) => /^CREATE VIRTUAL TABLE/i.test(t.sql)).map((t) => t.name);
    const shadow = (name: string) => virtual.some((v) => name.startsWith(`${v}_`));
    const emptied: string[] = [];
    db.exec("BEGIN");
    try {
      for (const { name } of tables) {
        if (KEPT_TABLES.has(name) || name.startsWith("sqlite_") || shadow(name)) continue;
        db.exec(`DELETE FROM ${ident(name)}`);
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
        const { path, archive } = opts.projectPath(id);
        setProject.run(path, archive ? 1 : 0, opts.now, opts.now, id);
        switchOff.run(id, opts.now);
      }
      db.prepare(
        "UPDATE automation_schedules SET paused = 1, next_run_at = NULL, skip_at = NULL, updated_at = ?",
      ).run(opts.now);
      db.exec("UPDATE github_prs SET session_id = NULL");
      db.exec("COMMIT");
    } catch (error) {
      db.exec("ROLLBACK");
      throw error;
    }
    db.exec("VACUUM");
    const automations = Number(
      (db.prepare("SELECT COUNT(*) AS n FROM automations").get()?.n as number | undefined) ?? 0,
    );
    const count = Number(
      (db.prepare("SELECT COUNT(*) AS n FROM projects").get()?.n as number | undefined) ?? 0,
    );
    return { projects: count, automations, emptied };
  } finally {
    db.close();
  }
}

/** The projects of a database, read-only: what the copy clones. */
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
