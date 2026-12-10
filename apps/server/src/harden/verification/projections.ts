import type { DatabaseSync } from "node:sqlite";
import { VerificationRecord } from "@codeden/contracts";
import { errorMessage } from "../../services/errors";

/**
 * The record file's tables (`docs/codeharden-verification-design.md` §6). `records` is the log:
 * rows are only appended. `runs`, `checks`, `lessons` and `reuse_index` are projections, written
 * by `project` in the same transaction as the record that changes them, and rebuilt by replaying
 * `records` in `seq` order.
 */

/**
 * The record file's schema version; a file with a newer one is refused and left untouched.
 * 2 (phase 2a): the `findings` projection. 3 (phase 2b): the `preflights` projection. An older
 * file keeps every row; its projections are filled again by replaying them (`openRecordFile`).
 */
export const VERIFICATION_SCHEMA_VERSION = 3;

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
  `CREATE TABLE IF NOT EXISTS findings (
    id TEXT PRIMARY KEY,
    project_id TEXT NOT NULL,
    pr_number INTEGER NOT NULL,
    run_id TEXT,
    state TEXT NOT NULL,
    data TEXT NOT NULL
  )`,
  "CREATE INDEX IF NOT EXISTS findings_pr ON findings (project_id, pr_number)",
  // A preflight has no pull request or head yet, so it isn't a row of `runs` (§3.1, "Preflight").
  `CREATE TABLE IF NOT EXISTS preflights (
    id TEXT PRIMARY KEY,
    project_id TEXT NOT NULL,
    session_id TEXT NOT NULL,
    change_key TEXT,
    state TEXT NOT NULL,
    finished_at TEXT NOT NULL,
    data TEXT NOT NULL
  )`,
  "CREATE INDEX IF NOT EXISTS preflights_session ON preflights (session_id)",
];

/** The projection tables, in the order they are emptied and compared. */
export const PROJECTION_TABLES = [
  "runs",
  "checks",
  "lessons",
  "reuse_index",
  "findings",
  "preflights",
] as const;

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
      if (r.state !== "running" || r.finishedAt !== null) {
        throw new ProjectionConflict(`run.started for ${r.id} isn't a running run`);
      }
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
      // A late high or critical alert's run supersedes the passed run on its head: its rows stay
      // as they were, only the projection reads it as `superseded` (§3.1, "Run states").
      if (r.trigger === "alert" && r.previousRunId) {
        const before = db
          .prepare("SELECT head_sha, state, data FROM runs WHERE id = ? AND project_id = ?")
          .get(r.previousRunId, r.projectId);
        if (before && String(before.state) === "passed" && String(before.head_sha) === r.headSha) {
          const data = { ...JSON.parse(String(before.data)), state: "superseded" };
          db.prepare("UPDATE runs SET state = 'superseded', data = ? WHERE id = ?").run(
            JSON.stringify(data),
            r.previousRunId,
          );
        }
      }
      return;
    }
    case "run.finished": {
      const r = record.payload;
      // The contract gives it an end state and time (`VerificationRunFinished`). Only a running run ends, once; a retry after `error` is a new run (trigger `retry`).
      const stored = sameRun(db, r.id, r);
      if (stored.state !== "running") {
        throw new ProjectionConflict(`run ${r.id} already ended ${stored.state}`);
      }
      db.prepare("UPDATE runs SET state = ?, finished_at = ?, data = ? WHERE id = ?").run(
        r.state,
        r.finishedAt,
        JSON.stringify(r),
        r.id,
      );
      return;
    }
    case "check.finished": {
      const c = record.payload;
      // A late result for a run that has ended (superseded) is still a fact about its head.
      sameRun(db, c.runId, c);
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
        .prepare("UPDATE lessons SET state = ?, data = ? WHERE id = ? AND project_id = ?")
        .run(l.state, JSON.stringify(l), l.id, l.projectId);
      if (Number(changed.changes) === 0) {
        throw new ProjectionConflict(`no lesson ${l.id} in project ${l.projectId}`);
      }
      return;
    }
    case "fix.started":
    case "fix.finished": {
      // No table of their own, but a round must belong to a run of the same pull request.
      const f = record.payload;
      sameRun(db, f.runId, { projectId: record.projectId, prNumber: f.prNumber });
      return;
    }
    case "finding.recorded": {
      const f = record.payload;
      if (f.runId !== null) sameRun(db, f.runId, f);
      db.prepare(
        "INSERT INTO findings (id, project_id, pr_number, run_id, state, data) VALUES (?, ?, ?, ?, ?, ?)",
      ).run(f.id, f.projectId, f.prNumber, f.runId, f.state, JSON.stringify(f));
      return;
    }
    case "finding.changed": {
      // The finding as it now is, whole: a rebuild gets its state, `touchedBy`, `confirmedBy`
      // and `dismissedReason` back from these rows alone.
      const f = record.payload;
      const changed = db
        .prepare(
          "UPDATE findings SET state = ?, data = ? WHERE id = ? AND project_id = ? AND pr_number = ?",
        )
        .run(f.state, JSON.stringify(f), f.id, f.projectId, f.prNumber);
      if (Number(changed.changes) === 0) {
        throw new ProjectionConflict(`no finding ${f.id} on #${f.prNumber} in ${f.projectId}`);
      }
      return;
    }
    case "preflight.recorded": {
      const p = record.payload;
      db.prepare(
        "INSERT INTO preflights (id, project_id, session_id, change_key, state, finished_at, data) VALUES (?, ?, ?, ?, ?, ?, ?)",
      ).run(p.id, p.projectId, p.sessionId, p.changeKey, p.state, p.finishedAt, JSON.stringify(p));
      return;
    }
    default:
      return;
  }
}

/**
 * The stored run `runId`; throws when there is none, or when it is of another project, pull
 * request or (when `expected` names one) head.
 */
function sameRun(
  db: DatabaseSync,
  runId: string,
  expected: { projectId: string; prNumber: number; headSha?: string },
): { state: string } {
  const row = db
    .prepare("SELECT project_id, pr_number, head_sha, state FROM runs WHERE id = ?")
    .get(runId);
  if (!row) throw new ProjectionConflict(`no run ${runId}`);
  if (
    String(row.project_id) !== expected.projectId ||
    Number(row.pr_number) !== expected.prNumber ||
    (expected.headSha !== undefined && String(row.head_sha) !== expected.headSha)
  ) {
    throw new ProjectionConflict(`run ${runId} is of another project, pull request or head`);
  }
  return { state: String(row.state) };
}

/** Thrown when a stored row can't be decoded by this build. */
export class RecordDecodeError extends Error {}

/** Decode `records` rows; a row this build can't read throws `RecordDecodeError`. */
export function readRecords(rows: Record<string, unknown>[]): VerificationRecord[] {
  return rows.map((row) => {
    try {
      return VerificationRecord.parse({
        seq: Number(row.seq),
        at: String(row.at),
        projectId: String(row.project_id),
        kind: String(row.kind),
        payload: JSON.parse(String(row.data)),
      });
    } catch (error) {
      throw new RecordDecodeError(
        `record ${String(row.seq)} can't be read: ${errorMessage(error)}`,
      );
    }
  });
}

/** Inside a transaction: empty the projections and apply every record again; returns how many. */
export function replay(db: DatabaseSync): number {
  for (const table of PROJECTION_TABLES) db.exec(`DELETE FROM ${table}`);
  const records = readRecords(
    db.prepare("SELECT seq, project_id, kind, at, data FROM records ORDER BY seq").all(),
  );
  for (const record of records) project(db, record);
  return records.length;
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
    case "finding.recorded":
    case "finding.changed":
      return { prNumber: record.payload.prNumber, runId: record.payload.runId };
    case "preflight.recorded":
      return { prNumber: null, runId: null };
    case "override.recorded":
    case "escape.recorded":
      return { prNumber: record.payload.prNumber, runId: null };
    case "flaky.recorded":
      return { prNumber: null, runId: record.payload.runId };
    case "mode.changed":
      return { prNumber: null, runId: null };
  }
}
