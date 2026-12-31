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
 * 2 (phase 2a): the `findings` projection. 3 (phase 2b): the `preflight_runs` and
 * `preflight_checks` projections. 4 (phase 3b): the `process` projection. 5 (phase 4a):
 * `review.recorded` rows, the stored verdicts a later run may reuse (an older build refuses the
 * file as newer rather than failing to read them). 6 (phase 5): `proposal.recorded` and
 * `proposal.changed` rows, read from `records` with no table of their own, and the run's `areas`
 * (for the same reason: an older build refuses the file instead of failing on them). 7 (phase 6):
 * the `global_lessons` projection (global lessons have no project of their own, so they are kept
 * apart from `lessons`, whose `project_id` stays required) and `shared_check.delivered` rows. An
 * older file keeps every row; its projections are filled again by replaying them
 * (`openRecordFile`). 8 (phase 4b): `audit.recorded` rows, the audit results a later run may
 * reuse, read from `records` with no table of their own. 10: `size.allowed` rows, read from
 * `records` too (9 was never released). 11: the `head_checks`, `releases` and `nightlies`
 * projections, what GitHub reported on heads, releases and nightly runs (`track/`).
 */
export const VERIFICATION_SCHEMA_VERSION = 11;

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
  // A preflight run (`trigger: preflight`) has no pull request or head yet, and `runs` and
  // `checks` need both, so its run and checks are projected here; the records are the same
  // `run.started`, `check.finished` and `run.finished` as every run's (§3.1, "Preflight").
  `CREATE TABLE IF NOT EXISTS preflight_runs (
    id TEXT PRIMARY KEY,
    project_id TEXT NOT NULL,
    session_id TEXT,
    change_key TEXT,
    state TEXT NOT NULL,
    started_at TEXT NOT NULL,
    finished_at TEXT,
    data TEXT NOT NULL
  )`,
  "CREATE INDEX IF NOT EXISTS preflight_runs_session ON preflight_runs (session_id)",
  `CREATE TABLE IF NOT EXISTS preflight_checks (
    id TEXT PRIMARY KEY,
    run_id TEXT NOT NULL,
    project_id TEXT NOT NULL,
    check_name TEXT NOT NULL,
    state TEXT NOT NULL,
    cause TEXT,
    finished_at TEXT NOT NULL,
    data TEXT NOT NULL
  )`,
  "CREATE INDEX IF NOT EXISTS preflight_checks_run ON preflight_checks (run_id)",
  // Process records (phase 3b): what wasted a run without failing a check (§3.3).
  `CREATE TABLE IF NOT EXISTS process (
    id TEXT PRIMARY KEY,
    project_id TEXT NOT NULL,
    cause TEXT NOT NULL,
    ended_at TEXT NOT NULL,
    data TEXT NOT NULL
  )`,
  "CREATE INDEX IF NOT EXISTS process_project ON process (project_id, ended_at)",
  `CREATE TABLE IF NOT EXISTS global_lessons (
    id TEXT PRIMARY KEY,
    source_project_id TEXT NOT NULL,
    state TEXT NOT NULL,
    data TEXT NOT NULL
  )`,
  // What GitHub reported (`track/`): one row per head, per tag and per run attempt, so a reading
  // recorded again replaces it and nothing counts twice.
  `CREATE TABLE IF NOT EXISTS head_checks (
    project_id TEXT NOT NULL,
    head_sha TEXT NOT NULL,
    data TEXT NOT NULL,
    PRIMARY KEY (project_id, head_sha)
  )`,
  `CREATE TABLE IF NOT EXISTS releases (
    project_id TEXT NOT NULL,
    tag TEXT NOT NULL,
    data TEXT NOT NULL,
    PRIMARY KEY (project_id, tag)
  )`,
  `CREATE TABLE IF NOT EXISTS nightlies (
    project_id TEXT NOT NULL,
    run_id INTEGER NOT NULL,
    attempt INTEGER NOT NULL,
    data TEXT NOT NULL,
    PRIMARY KEY (project_id, run_id, attempt)
  )`,
];

/** The projection tables, in the order they are emptied and compared. */
export const PROJECTION_TABLES = [
  "runs",
  "checks",
  "lessons",
  "reuse_index",
  "findings",
  "preflight_runs",
  "preflight_checks",
  "process",
  "global_lessons",
  "head_checks",
  "releases",
  "nightlies",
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
      if (r.trigger === "preflight") {
        db.prepare(
          "INSERT INTO preflight_runs (id, project_id, session_id, change_key, state, started_at, finished_at, data) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
        ).run(
          r.id,
          r.projectId,
          r.requestedBy.sessionId ?? null,
          r.changeKey,
          r.state,
          r.startedAt,
          r.finishedAt,
          JSON.stringify(r),
        );
        return;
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
      if (r.trigger === "preflight") {
        const stored = samePreflight(db, r.id, r.projectId);
        if (stored.state !== "running") {
          throw new ProjectionConflict(`preflight ${r.id} already ended ${stored.state}`);
        }
        db.prepare(
          "UPDATE preflight_runs SET state = ?, finished_at = ?, change_key = ?, data = ? WHERE id = ?",
        ).run(r.state, r.finishedAt, r.changeKey, JSON.stringify(r), r.id);
        return;
      }
      // The contract gives it an end state and time (`VerificationRunFinished`). Only a running run ends, once; a retry after `error` is a new run (trigger `retry`).
      const stored = sameRun(db, r.id, prRun(r));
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
      if (c.prNumber === null) {
        // A preflight's check: never reused (nothing was run, and there is no head).
        const stored = samePreflight(db, c.runId, c.projectId);
        if (stored.state !== "running") {
          throw new ProjectionConflict(`preflight ${c.runId} already ended ${stored.state}`);
        }
        db.prepare(
          "INSERT INTO preflight_checks (id, run_id, project_id, check_name, state, cause, finished_at, data) VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
        ).run(
          c.id,
          c.runId,
          c.projectId,
          c.check,
          c.state,
          c.cause,
          c.finishedAt,
          JSON.stringify(c),
        );
        return;
      }
      // A late result for a run that has ended (superseded) is still a fact about its head.
      sameRun(db, c.runId, prRun(c));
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
    case "review.recorded":
    case "audit.recorded": {
      // No table of its own (read from `records`), but a verdict or an audit belongs to its
      // run's head.
      const r = record.payload;
      sameRun(db, r.runId, { projectId: r.projectId, prNumber: r.prNumber, headSha: r.headSha });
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
    case "process.recorded": {
      const p = record.payload;
      db.prepare(
        "INSERT INTO process (id, project_id, cause, ended_at, data) VALUES (?, ?, ?, ?, ?)",
      ).run(p.id, p.projectId, p.cause, p.endedAt, JSON.stringify(p));
      return;
    }
    case "proposal.changed": {
      // No table of their own (read from `records`), but a change needs the proposal it changes.
      const p = record.payload;
      const known = db
        .prepare(
          "SELECT 1 FROM records WHERE kind = 'proposal.recorded' AND project_id = ? AND json_extract(data, '$.id') = ?",
        )
        .get(p.projectId, p.id);
      if (!known) throw new ProjectionConflict(`no proposal ${p.id} in project ${p.projectId}`);
      return;
    }
    case "global_lesson.recorded": {
      const g = record.payload;
      db.prepare(
        "INSERT INTO global_lessons (id, source_project_id, state, data) VALUES (?, ?, ?, ?)",
      ).run(g.id, g.source.projectId, g.state, JSON.stringify(g));
      return;
    }
    case "global_lesson.changed": {
      const g = record.payload;
      const changed = db
        .prepare("UPDATE global_lessons SET state = ?, data = ? WHERE id = ?")
        .run(g.state, JSON.stringify(g), g.id);
      if (Number(changed.changes) === 0) throw new ProjectionConflict(`no global lesson ${g.id}`);
      return;
    }
    case "head_checks.recorded": {
      const h = record.payload;
      db.prepare(
        "INSERT OR REPLACE INTO head_checks (project_id, head_sha, data) VALUES (?, ?, ?)",
      ).run(h.projectId, h.headSha, JSON.stringify(h));
      return;
    }
    case "release.recorded": {
      const r = record.payload;
      db.prepare("INSERT OR REPLACE INTO releases (project_id, tag, data) VALUES (?, ?, ?)").run(
        r.projectId,
        r.tag,
        JSON.stringify(r),
      );
      return;
    }
    case "release.removed":
      db.prepare("DELETE FROM releases WHERE project_id = ? AND tag = ?").run(
        record.payload.projectId,
        record.payload.tag,
      );
      return;
    case "nightly.recorded": {
      const n = record.payload;
      db.prepare(
        "INSERT OR REPLACE INTO nightlies (project_id, run_id, attempt, data) VALUES (?, ?, ?, ?)",
      ).run(n.projectId, n.runId, n.attempt, JSON.stringify(n));
      return;
    }
    default:
      return;
  }
}

/** A pull request's run or check: the contract gives it a pull request and head (only a preflight's has none). */
function prRun(r: { projectId: string; prNumber: number | null; headSha: string | null }): {
  projectId: string;
  prNumber: number;
  headSha: string;
} {
  if (r.prNumber === null || r.headSha === null) {
    throw new ProjectionConflict("a pull request's run without a pull request or head");
  }
  return { projectId: r.projectId, prNumber: r.prNumber, headSha: r.headSha };
}

/** The stored preflight run `runId` of `projectId`; throws when there is none. */
function samePreflight(db: DatabaseSync, runId: string, projectId: string): { state: string } {
  const row = db.prepare("SELECT project_id, state FROM preflight_runs WHERE id = ?").get(runId);
  if (!row || String(row.project_id) !== projectId) {
    throw new ProjectionConflict(`no preflight ${runId} in project ${projectId}`);
  }
  return { state: String(row.state) };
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
    case "review.recorded":
    case "audit.recorded":
      return { prNumber: record.payload.prNumber, runId: record.payload.runId };
    case "override.recorded":
    case "escape.recorded":
    case "escape.changed":
    case "process.recorded":
    case "size.allowed":
      return { prNumber: record.payload.prNumber, runId: null };
    case "proposal.recorded":
    case "proposal.changed":
      return { prNumber: record.payload.pr, runId: null };
    case "flaky.recorded":
      return { prNumber: null, runId: record.payload.runId };
    case "head_checks.recorded":
      return { prNumber: record.payload.prNumber, runId: null };
    case "mode.changed":
    case "global_lesson.recorded":
    case "global_lesson.changed":
    case "shared_check.delivered":
    case "release.recorded":
    case "release.removed":
    case "nightly.recorded":
      return { prNumber: null, runId: null };
  }
}
