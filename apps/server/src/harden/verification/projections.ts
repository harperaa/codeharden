import type { DatabaseSync } from "node:sqlite";
import type { VerificationRecord } from "@codeden/contracts";

/**
 * The record file's tables (`docs/codeharden-verification-design.md` §6). `records` is the log:
 * rows are only appended. `runs`, `checks`, `lessons` and `reuse_index` are projections, written
 * by `project` in the same transaction as the record that changes them, and rebuilt by replaying
 * `records` in `seq` order.
 */

/** The record file's schema version; a file with a newer one is refused and left untouched. */
export const VERIFICATION_SCHEMA_VERSION = 1;

/** Run every time the file is opened; a later version adds to it, never rewrites rows. */
export const VERIFICATION_SCHEMA = [
  "CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT NOT NULL)",
  `CREATE TABLE IF NOT EXISTS records (
    seq INTEGER PRIMARY KEY AUTOINCREMENT,
    project_id TEXT NOT NULL,
    pr_number INTEGER,
    run_id TEXT,
    kind TEXT NOT NULL,
    at TEXT NOT NULL,
    data TEXT NOT NULL
  )`,
  "CREATE INDEX IF NOT EXISTS records_project ON records (project_id, at)",
  "CREATE INDEX IF NOT EXISTS records_pr ON records (project_id, pr_number)",
  `CREATE TABLE IF NOT EXISTS runs (
    id TEXT PRIMARY KEY,
    project_id TEXT NOT NULL,
    pr_number INTEGER NOT NULL,
    head_sha TEXT NOT NULL,
    state TEXT NOT NULL,
    started_at TEXT NOT NULL,
    finished_at TEXT,
    data TEXT NOT NULL
  )`,
  "CREATE INDEX IF NOT EXISTS runs_pr ON runs (project_id, pr_number)",
  // One active run per project and pull request (§7, "The same pull request verified twice").
  "CREATE UNIQUE INDEX IF NOT EXISTS runs_active ON runs (project_id, pr_number) WHERE state = 'running'",
  `CREATE TABLE IF NOT EXISTS checks (
    id TEXT PRIMARY KEY,
    run_id TEXT NOT NULL,
    project_id TEXT NOT NULL,
    pr_number INTEGER NOT NULL,
    head_sha TEXT NOT NULL,
    check_name TEXT NOT NULL,
    state TEXT NOT NULL,
    cause TEXT,
    finished_at TEXT NOT NULL,
    data TEXT NOT NULL
  )`,
  "CREATE INDEX IF NOT EXISTS checks_run ON checks (run_id)",
  "CREATE INDEX IF NOT EXISTS checks_project ON checks (project_id, finished_at)",
  `CREATE TABLE IF NOT EXISTS lessons (
    id TEXT PRIMARY KEY,
    project_id TEXT NOT NULL,
    state TEXT NOT NULL,
    data TEXT NOT NULL
  )`,
  "CREATE INDEX IF NOT EXISTS lessons_project ON lessons (project_id)",
  `CREATE TABLE IF NOT EXISTS reuse_index (
    project_id TEXT NOT NULL,
    check_name TEXT NOT NULL,
    input_key TEXT NOT NULL,
    run_id TEXT NOT NULL,
    check_id TEXT NOT NULL,
    head_sha TEXT NOT NULL,
    state TEXT NOT NULL,
    finished_at TEXT NOT NULL,
    PRIMARY KEY (project_id, check_name, input_key)
  )`,
];

/** The projection tables, in the order they are emptied and compared. */
export const PROJECTION_TABLES = ["runs", "checks", "lessons", "reuse_index"] as const;

/** Thrown when a record contradicts the projections (an unknown run, a second active run). */
export class ProjectionConflict extends Error {}

/**
 * Apply one record to the projections. Runs inside the caller's transaction: a throw here rolls
 * back the record too. Kinds without a projection (fix rounds, overrides, escapes, flaky results,
 * mode changes) are read from `records` itself.
 */
export function project(db: DatabaseSync, record: VerificationRecord): void {
  switch (record.kind) {
    case "run.started": {
      const r = record.payload;
      db.prepare(
        "INSERT INTO runs (id, project_id, pr_number, head_sha, state, started_at, finished_at, data) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
      ).run(
        r.id,
        r.projectId,
        r.prNumber,
        r.headSha,
        r.state,
        r.startedAt,
        r.finishedAt,
        JSON.stringify(r),
      );
      return;
    }
    case "run.finished": {
      const r = record.payload;
      if (r.state === "running" || r.finishedAt === null) {
        throw new ProjectionConflict(`run.finished for ${r.id} has no end`);
      }
      const changed = db
        .prepare("UPDATE runs SET state = ?, finished_at = ?, data = ? WHERE id = ?")
        .run(r.state, r.finishedAt, JSON.stringify(r), r.id);
      if (Number(changed.changes) === 0) throw new ProjectionConflict(`no run ${r.id}`);
      return;
    }
    case "check.finished": {
      const c = record.payload;
      if (!db.prepare("SELECT 1 FROM runs WHERE id = ?").get(c.runId)) {
        throw new ProjectionConflict(`no run ${c.runId}`);
      }
      db.prepare(
        "INSERT INTO checks (id, run_id, project_id, pr_number, head_sha, check_name, state, cause, finished_at, data) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
      ).run(
        c.id,
        c.runId,
        c.projectId,
        c.prNumber,
        c.headSha,
        c.check,
        c.state,
        c.cause,
        c.finishedAt,
        JSON.stringify(c),
      );
      // Only a result that was executed, decided and keyed can be reused later; the newest wins.
      if (c.reused === null && c.inputKey !== "" && (c.state === "pass" || c.state === "fail")) {
        db.prepare(
          "INSERT OR REPLACE INTO reuse_index (project_id, check_name, input_key, run_id, check_id, head_sha, state, finished_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
        ).run(c.projectId, c.check, c.inputKey, c.runId, c.id, c.headSha, c.state, c.finishedAt);
      }
      return;
    }
    case "lesson.recorded": {
      const l = record.payload;
      db.prepare("INSERT INTO lessons (id, project_id, state, data) VALUES (?, ?, ?, ?)").run(
        l.id,
        l.projectId,
        l.state,
        JSON.stringify(l),
      );
      return;
    }
    case "lesson.changed": {
      const l = record.payload;
      const changed = db
        .prepare("UPDATE lessons SET state = ?, data = ? WHERE id = ?")
        .run(l.state, JSON.stringify(l), l.id);
      if (Number(changed.changes) === 0) throw new ProjectionConflict(`no lesson ${l.id}`);
      return;
    }
    default:
      return;
  }
}

/** The pull request and run a record is about, for the `records` row's columns. */
export function recordKeys(record: VerificationRecord): {
  prNumber: number | null;
  runId: string | null;
} {
  switch (record.kind) {
    case "run.started":
    case "run.finished":
      return { prNumber: record.payload.prNumber, runId: record.payload.id };
    case "check.finished":
    case "fix.started":
    case "fix.finished":
    case "lesson.recorded":
    case "lesson.changed":
      return { prNumber: record.payload.prNumber, runId: record.payload.runId };
    case "override.recorded":
    case "escape.recorded":
      return { prNumber: record.payload.prNumber, runId: null };
    case "flaky.recorded":
      return { prNumber: null, runId: record.payload.runId };
    case "mode.changed":
      return { prNumber: null, runId: null };
  }
}
