import { existsSync } from "node:fs";
import { join } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import {
  VerificationCheckResult,
  VerificationFinding,
  type VerificationFixRound,
  VerificationGlobalLesson,
  VerificationHeadChecks,
  VerificationLesson,
  VerificationNightly,
  VerificationProcessEvent,
  VerificationRecord,
  type VerificationRecordInput,
  type VerificationRecordKind,
  type VerificationRecordStatus,
  VerificationRelease,
  VerificationRun,
} from "@codeden/contracts";
import { errorMessage } from "../../services/errors";
import type { MarkerState } from "./ownership";
import {
  PROJECTION_TABLES,
  ProjectionConflict,
  project,
  RecordDecodeError,
  readRecords,
  recordKeys,
  replay,
} from "./projections";
import {
  makeNewRecordFile,
  missingRecord,
  OFFER,
  openRecordFile,
  rollbackQuietly,
  VERIFICATION_RECORD_FILE,
  VERIFICATION_RECORD_MARKER_FILE,
  VerificationRecordUnavailable,
} from "./record-file";

export {
  VERIFICATION_RECORD_FILE,
  VERIFICATION_RECORD_MARKER_FILE,
  VerificationRecordUnavailable,
} from "./record-file";

export interface VerificationRecordDbOptions {
  home: string;
  log?: (message: string) => void;
}

/** A pull request's run: every run but a preflight, so it has a pull request and a head. */
export type PrRun = VerificationRun & { prNumber: number; headSha: string };
/** A check of a pull request's run. */
export type PrCheck = VerificationCheckResult & { prNumber: number; headSha: string };

/** `runs` and `checks` hold only pull requests' rows (a preflight's are in their own tables). */
function onPr<T extends { prNumber: number | null; headSha: string | null }>(
  row: T,
): T & { prNumber: number; headSha: string } {
  if (row.prNumber === null || row.headSha === null) {
    throw new RecordDecodeError("a pull request's row without a pull request or head");
  }
  return row as T & { prNumber: number; headSha: string };
}

/** Which records to read. */
export interface RecordFilter {
  projectId?: string;
  kinds?: VerificationRecordKind[];
  /** Records after this `seq`. */
  afterSeq?: number;
}

/** SQLite's primary result code for a broken constraint (a unique index, a primary key). */
const SQLITE_CONSTRAINT = 19;

const isConstraint = (error: unknown): boolean => {
  const code = (error as { errcode?: unknown } | null)?.errcode;
  return typeof code === "number" && (code & 0xff) === SQLITE_CONSTRAINT;
};

/** `meta` keys of the factory intake: its cursor in upstream's log, and its saved state. */
const INTAKE_CURSOR = "intake_seq";
const INTAKE_STATE = "intake_state";

/** What an intake batch can do inside its transaction (`intakeBatch`). */
export interface IntakeTx {
  append(input: VerificationRecordInput): VerificationRecord;
  /** Run `fn` in a savepoint: a record that contradicts the projections is undone, null back. */
  attempt<T>(fn: () => T): T | null;
  /** Whether the record has a run of this pull request (any origin). */
  knowsPr(projectId: string, prNumber: number): boolean;
  /** The pull request's runs as they now stand, oldest first. */
  runs(projectId: string, prNumber: number): PrRun[];
  lesson(id: string): VerificationLesson | null;
  /** The pull request's fix rounds, each as last recorded. */
  fixes(projectId: string, prNumber: number): VerificationFixRound[];
}

/** Append one checked record and apply it, inside the caller's transaction. */
function insertRecord(db: DatabaseSync, checked: VerificationRecord): VerificationRecord {
  const keys = recordKeys(checked);
  const inserted = db
    .prepare(
      "INSERT INTO records (project_id, pr_number, run_id, kind, at, data) VALUES (?, ?, ?, ?, ?, ?)",
    )
    .run(
      checked.projectId,
      keys.prNumber,
      keys.runId,
      checked.kind,
      checked.at,
      JSON.stringify(checked.payload),
    );
  const stored = { ...checked, seq: Number(inserted.lastInsertRowid) } as VerificationRecord;
  project(db, stored);
  return stored;
}

const parseRows = <T>(rows: Record<string, unknown>[], parse: (v: unknown) => T): T[] =>
  rows.map((row) => {
    try {
      return parse(JSON.parse(String(row.data)));
    } catch (error) {
      throw new RecordDecodeError(errorMessage(error));
    }
  });

/**
 * `<home>/harden-verification.db`: the fork's own SQLite file, made and versioned as the compute
 * ledger is (`sandboxes/ledger-db.ts`), never a Drizzle migration in `codeden.db`. Opened on
 * first use by the rules of `record-file.ts`. A file that is foreign, newer, unreadable, or made
 * here and now gone is never replaced on its own: `status()` names the cause, every read and
 * write throws `VerificationRecordUnavailable`, and it is tried again on the next use, so a file
 * put back works at once. A stored row this build can't decode keeps the store unavailable until
 * `recheck()` reads every record cleanly or `startNew()` (a person's action) sets the file aside.
 * Nothing here deletes a record file.
 */
export class VerificationRecordDb {
  readonly file: string;
  private readonly marker: string;
  private db: DatabaseSync | null = null;
  /** Why a stored row couldn't be decoded; set until `recheck()` or `startNew()`. */
  private undecodable: string | null = null;

  constructor(private readonly opts: VerificationRecordDbOptions) {
    this.file = join(opts.home, VERIFICATION_RECORD_FILE);
    this.marker = join(opts.home, VERIFICATION_RECORD_MARKER_FILE);
  }

  /** Whether the record can be used now (opening it when it isn't yet). */
  status(): VerificationRecordStatus {
    try {
      this.open();
      return { state: "ok", reason: null };
    } catch (error) {
      if (error instanceof VerificationRecordUnavailable) {
        return { state: error.state, reason: error.message };
      }
      return { state: "unreadable", reason: errorMessage(error) };
    }
  }

  private open(): DatabaseSync {
    if (this.undecodable !== null) {
      throw new VerificationRecordUnavailable(
        "unreadable",
        `The verification record has a row this build can't read (${this.undecodable}). ${OFFER}`,
      );
    }
    if (this.db) {
      if (existsSync(this.file)) return this.db;
      this.close();
      throw missingRecord();
    }
    this.db = openRecordFile(this.file, this.marker, this.opts.log);
    return this.db;
  }

  /** Run `work` on the open record; a failure of the file closes it so the next use reopens. */
  private use<T>(work: (db: DatabaseSync) => T): T {
    const db = this.open();
    try {
      return work(db);
    } catch (error) {
      if (error instanceof ProjectionConflict) throw error;
      if (isConstraint(error)) throw new ProjectionConflict(errorMessage(error));
      this.close();
      if (error instanceof RecordDecodeError) this.undecodable = error.message;
      throw new VerificationRecordUnavailable(
        "unreadable",
        `The verification record couldn't be used: ${errorMessage(error)}`,
      );
    }
  }

  /** Run `work` in one `BEGIN IMMEDIATE` transaction; a failed rollback never hides the cause. */
  private transaction<T>(work: (db: DatabaseSync) => T): T {
    return this.use((db) => {
      db.exec("BEGIN IMMEDIATE");
      try {
        const result = work(db);
        db.exec("COMMIT");
        return result;
      } catch (error) {
        rollbackQuietly(db);
        throw error;
      }
    });
  }

  /**
   * Append one record and apply it to the projections in the same transaction: both are written
   * or neither is. A record that contradicts the projections (a check for an unknown run, a
   * second active run for a pull request, another project's run) throws `ProjectionConflict`.
   */
  append(input: VerificationRecordInput): VerificationRecord {
    const checked = VerificationRecord.parse({ ...input, seq: 1 });
    return this.transaction((db) => insertRecord(db, checked));
  }

  /**
   * The factory intake's cursor (the last upstream `seq` it read) and its saved state, from
   * `meta`; 0 and null before its first pass.
   */
  intakeCursor(): { cursor: number; state: string | null } {
    return this.use((db) => {
      const read = (key: string) =>
        db.prepare("SELECT value FROM meta WHERE key = ?").get(key) as
          | { value: string }
          | undefined;
      return {
        cursor: Number(read(INTAKE_CURSOR)?.value ?? 0),
        state: read(INTAKE_STATE)?.value ?? null,
      };
    });
  }

  /**
   * One intake batch in one transaction (§3.3, "Replay without loss or duplicates"): every record
   * `work` appends, and the cursor and state it returns, commit together or not at all. A record
   * that contradicts the projections is skipped through `attempt` (a savepoint), never half
   * written.
   */
  intakeBatch(work: (tx: IntakeTx) => { cursor: number; state: string }): void {
    this.transaction((db) => {
      const tx: IntakeTx = {
        append: (input) => insertRecord(db, VerificationRecord.parse({ ...input, seq: 1 })),
        attempt: (fn) => {
          db.exec("SAVEPOINT intake_row");
          try {
            const out = fn();
            db.exec("RELEASE intake_row");
            return out;
          } catch (error) {
            db.exec("ROLLBACK TO intake_row");
            db.exec("RELEASE intake_row");
            if (error instanceof ProjectionConflict || isConstraint(error)) return null;
            throw error;
          }
        },
        knowsPr: (projectId, prNumber) =>
          db
            .prepare("SELECT 1 FROM runs WHERE project_id = ? AND pr_number = ? LIMIT 1")
            .get(projectId, prNumber) !== undefined,
        runs: (projectId, prNumber) =>
          parseRows(
            db
              .prepare(
                "SELECT data FROM runs WHERE project_id = ? AND pr_number = ? ORDER BY started_at, rowid",
              )
              .all(projectId, prNumber),
            (v) => onPr(VerificationRun.parse(v)),
          ),
        lesson: (id) => {
          const row = db.prepare("SELECT data FROM lessons WHERE id = ?").get(id);
          return row ? VerificationLesson.parse(JSON.parse(String(row.data))) : null;
        },
        fixes: (projectId, prNumber) => {
          const rows = readRecords(
            db
              .prepare(
                "SELECT seq, project_id, kind, at, data FROM records WHERE project_id = ? AND pr_number = ? AND kind IN ('fix.started', 'fix.finished') ORDER BY seq",
              )
              .all(projectId, prNumber),
          );
          const last = new Map<string, VerificationFixRound>();
          for (const r of rows) {
            if (r.kind === "fix.started" || r.kind === "fix.finished")
              last.set(r.payload.id, r.payload);
          }
          return [...last.values()];
        },
      };
      const { cursor, state } = work(tx);
      const put = db.prepare("INSERT OR REPLACE INTO meta (key, value) VALUES (?, ?)");
      put.run(INTAKE_CURSOR, String(cursor));
      put.run(INTAKE_STATE, state);
    });
  }

  /** Process records, oldest first; optionally of one project. */
  processes(projectId?: string): VerificationProcessEvent[] {
    const { sql, args } = whereOf([["project_id = ?", projectId]]);
    return this.use((db) =>
      parseRows(
        db.prepare(`SELECT data FROM process${sql} ORDER BY ended_at, rowid`).all(...args),
        (v) => VerificationProcessEvent.parse(v),
      ),
    );
  }

  /** Records in `seq` order. A row this build can't read makes the record unreadable. */
  records(filter: RecordFilter = {}): VerificationRecord[] {
    if (filter.kinds?.length === 0) return [];
    const { sql, args } = whereOf(
      [
        ["project_id = ?", filter.projectId],
        ["seq > ?", filter.afterSeq],
      ],
      filter.kinds?.map((kind) => ["kind = ?", kind] as const),
    );
    return this.use((db) =>
      readRecords(
        db
          .prepare(`SELECT seq, project_id, kind, at, data FROM records${sql} ORDER BY seq`)
          .all(...args),
      ),
    );
  }

  /**
   * Read and decode every record again. When all of them can be read, a store made unavailable
   * by an undecodable row is usable again only once that full read has succeeded; any failure on
   * the way (the open, a lock, a row that still can't be decoded) leaves it unavailable. Returns
   * the status.
   */
  recheck(): VerificationRecordStatus {
    const before = this.undecodable;
    // The flag would make `records()` refuse at once; it is lifted only for this read.
    this.undecodable = null;
    try {
      this.records();
    } catch {
      // A row that still can't be decoded set the flag again in `use`; any other failure leaves
      // the flag as it was, since no full read proved the record readable.
      if (this.undecodable === null) this.undecodable = before;
    }
    return this.status();
  }

  /** Pull requests' runs, oldest first; optionally of one project or one pull request. */
  runs(filter: { projectId?: string; prNumber?: number } = {}): PrRun[] {
    const { sql, args } = whereOf([
      ["project_id = ?", filter.projectId],
      ["pr_number = ?", filter.prNumber],
    ]);
    return this.use((db) =>
      parseRows(
        // Runs started in the same millisecond keep the order they were recorded in.
        db.prepare(`SELECT data FROM runs${sql} ORDER BY started_at, rowid`).all(...args),
        (v) => onPr(VerificationRun.parse(v)),
      ),
    );
  }

  /**
   * Check results, oldest first (in the order recorded); optionally of one project or one run.
   * A check whose result changed during a run has a row per result: `latestPerCheck` reads the
   * current one. The order is the record's (`seq`): rows are projected in `seq` order, on append
   * and on replay alike, so `rowid` follows it. A result's own time isn't used, since a clock that
   * moved back would put an older result last.
   */
  checks(filter: { projectId?: string; runId?: string } = {}): PrCheck[] {
    const { sql, args } = whereOf([
      ["project_id = ?", filter.projectId],
      ["run_id = ?", filter.runId],
    ]);
    return this.use((db) =>
      parseRows(db.prepare(`SELECT data FROM checks${sql} ORDER BY rowid`).all(...args), (v) =>
        onPr(VerificationCheckResult.parse(v)),
      ),
    );
  }

  /** Verification lessons as they now stand; optionally of one project. */
  lessons(projectId?: string): VerificationLesson[] {
    const { sql, args } = whereOf([["project_id = ?", projectId]]);
    return this.use((db) =>
      parseRows(db.prepare(`SELECT data FROM lessons${sql} ORDER BY id`).all(...args), (v) =>
        VerificationLesson.parse(v),
      ),
    );
  }

  /** Global lessons (phase 6) as they now stand, oldest confirmation first. */
  globalLessons(): VerificationGlobalLesson[] {
    return this.use((db) =>
      parseRows(db.prepare("SELECT data FROM global_lessons ORDER BY rowid").all(), (v) =>
        VerificationGlobalLesson.parse(v),
      ),
    );
  }

  /** The checks recorded for one head, or null (`track/`). */
  headChecks(projectId: string, headSha: string): VerificationHeadChecks | null {
    return this.use((db) => {
      const row = db
        .prepare("SELECT data FROM head_checks WHERE project_id = ? AND head_sha = ?")
        .get(projectId, headSha);
      return row ? (parseRows([row], (v) => VerificationHeadChecks.parse(v))[0] ?? null) : null;
    });
  }

  /** A project's releases as they now stand, newest tag first. */
  releases(projectId: string): VerificationRelease[] {
    return this.use((db) =>
      parseRows(
        db
          .prepare("SELECT data FROM releases WHERE project_id = ? ORDER BY tag DESC")
          .all(projectId),
        (v) => VerificationRelease.parse(v),
      ),
    );
  }

  /** A project's nightly runs, newest first, each run's newest attempt. */
  nightlies(projectId: string): VerificationNightly[] {
    return this.use((db) =>
      parseRows(
        db
          .prepare(
            "SELECT data FROM nightlies n WHERE project_id = ? AND attempt = (SELECT MAX(attempt) FROM nightlies m WHERE m.project_id = n.project_id AND m.run_id = n.run_id) ORDER BY run_id DESC",
          )
          .all(projectId),
        (v) => VerificationNightly.parse(v),
      ),
    );
  }

  /** Findings, oldest first; optionally of one project or one pull request. */
  findings(filter: { projectId?: string; prNumber?: number } = {}): VerificationFinding[] {
    const { sql, args } = whereOf([
      ["project_id = ?", filter.projectId],
      ["pr_number = ?", filter.prNumber],
    ]);
    return this.use((db) =>
      parseRows(db.prepare(`SELECT data FROM findings${sql} ORDER BY rowid`).all(...args), (v) =>
        VerificationFinding.parse(v),
      ),
    );
  }

  /** Preflight runs (`trigger: preflight`), oldest first; optionally of one session. */
  preflights(filter: { sessionId?: string } = {}): VerificationRun[] {
    const { sql, args } = whereOf([["session_id = ?", filter.sessionId]]);
    return this.use((db) =>
      parseRows(
        db.prepare(`SELECT data FROM preflight_runs${sql} ORDER BY rowid`).all(...args),
        (v) => VerificationRun.parse(v),
      ),
    );
  }

  /** A preflight run's checks, in the order recorded. */
  preflightChecks(runId: string): VerificationCheckResult[] {
    return this.use((db) =>
      parseRows(
        db.prepare("SELECT data FROM preflight_checks WHERE run_id = ? ORDER BY rowid").all(runId),
        (v) => VerificationCheckResult.parse(v),
      ),
    );
  }

  /** The newest executed result of `check` with this input key in the project, if any. */
  reusable(
    projectId: string,
    check: string,
    inputKey: string,
  ): { runId: string; checkId: string; headSha: string; state: string; finishedAt: string } | null {
    return this.use((db) => {
      const row = db
        .prepare(
          "SELECT run_id, check_id, head_sha, state, finished_at FROM reuse_index WHERE project_id = ? AND check_name = ? AND input_key = ?",
        )
        .get(projectId, check, inputKey);
      if (!row) return null;
      return {
        runId: String(row.run_id),
        checkId: String(row.check_id),
        headSha: String(row.head_sha),
        state: String(row.state),
        finishedAt: String(row.finished_at),
      };
    });
  }

  /** Every projection row, table by table in key order: what `rebuild()` must give again. */
  projectionRows(): Record<(typeof PROJECTION_TABLES)[number], Record<string, unknown>[]> {
    return this.use((db) => {
      const order = {
        runs: "id",
        checks: "id",
        lessons: "id",
        reuse_index: "project_id, check_name, input_key",
        findings: "id",
        preflight_runs: "id",
        preflight_checks: "id",
        process: "id",
        global_lessons: "id",
        head_checks: "project_id, head_sha",
        releases: "project_id, tag",
        nightlies: "project_id, run_id, attempt",
      };
      const out = {} as Record<(typeof PROJECTION_TABLES)[number], Record<string, unknown>[]>;
      for (const table of PROJECTION_TABLES) {
        out[table] = db
          .prepare(`SELECT * FROM ${table} ORDER BY ${order[table]}`)
          .all()
          .map((row) => ({ ...row }));
      }
      return out;
    });
  }

  /** Empty the projections and replay every record in `seq` order; returns how many. */
  rebuild(): number {
    return this.transaction((db) => replay(db));
  }

  /**
   * Start a new record (a person's action on the Verification page): a file that is there is
   * moved aside as `.set-aside-<time>` (renamed, never deleted, and never over an earlier
   * set-aside file), and an empty record is made in its place. Nothing is carried over. An
   * undecodable row stops blocking the store only once that has succeeded: on a throw the
   * record stays unavailable. `oldMarker` is what this home's marker said before (`ownsRecord`).
   */
  startNew(now: Date): { movedTo: string | null; oldMarker: MarkerState } {
    this.close();
    const result = makeNewRecordFile(this.file, this.marker, now);
    this.undecodable = null;
    this.opts.log?.(
      `verification: started a new record${result.movedTo ? "; the old one was set aside" : ""}`,
    );
    return result;
  }

  close(): void {
    try {
      this.db?.close();
    } catch {
      // Already closed.
    }
    this.db = null;
  }
}

/** Each check's newest result, in the order the checks first appeared. */
export function latestPerCheck(
  rows: readonly VerificationCheckResult[],
): VerificationCheckResult[] {
  // A Map keeps each key where it was first set, and `set` replaces the value: the newest wins.
  const byCheck = new Map<string, VerificationCheckResult>();
  for (const row of rows) byCheck.set(row.check, row);
  return [...byCheck.values()];
}

type Arg = string | number;

/**
 * A WHERE clause from the conditions whose value is given (joined by AND), plus `anyOf`
 * conditions joined by OR in a group of their own. Values are always bound, never written in.
 */
function whereOf(
  all: (readonly [string, Arg | undefined])[],
  anyOf: (readonly [string, Arg])[] = [],
): { sql: string; args: Arg[] } {
  const given = all.filter((c): c is readonly [string, Arg] => c[1] !== undefined);
  const parts = given.map(([clause]) => clause);
  const args = given.map(([, value]) => value);
  if (anyOf.length > 0) {
    parts.push(`(${anyOf.map(([clause]) => clause).join(" OR ")})`);
    args.push(...anyOf.map(([, value]) => value));
  }
  return { sql: parts.length ? ` WHERE ${parts.join(" AND ")}` : "", args };
}
