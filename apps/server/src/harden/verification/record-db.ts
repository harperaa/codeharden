import { chmodSync, existsSync, renameSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import {
  VerificationCheckResult,
  VerificationLesson,
  VerificationRecord,
  type VerificationRecordInput,
  type VerificationRecordKind,
  type VerificationRecordMarkerFile,
  type VerificationRecordState,
  type VerificationRecordStatus,
  VerificationRun,
} from "@codeden/contracts";
import { writeJsonFile } from "../../json-file";
import { errorMessage } from "../../services/errors";
import {
  PROJECTION_TABLES,
  ProjectionConflict,
  project,
  recordKeys,
  VERIFICATION_SCHEMA,
  VERIFICATION_SCHEMA_VERSION,
} from "./projections";

/** The verification record's file in the server's home (design §6, decision 5). */
export const VERIFICATION_RECORD_FILE = "harden-verification.db";

/** The file that says a record was made in this home (`VerificationRecordMarkerFile`). */
export const VERIFICATION_RECORD_MARKER_FILE = "harden-verification-record.json";

/** Thrown when the record can't be used; `state` says why and the message is safe to show. */
export class VerificationRecordUnavailable extends Error {
  constructor(
    readonly state: Exclude<VerificationRecordState, "ok">,
    message: string,
  ) {
    super(message);
  }
}

export interface VerificationRecordDbOptions {
  home: string;
  log?: (message: string) => void;
}

/** Which records to read. */
export interface RecordFilter {
  projectId?: string;
  kinds?: VerificationRecordKind[];
  /** Records after this `seq`. */
  afterSeq?: number;
}

const OFFER =
  "Put a readable copy back, or start a new record on the Verification page. Until then no verification starts and no status turns green";

/** SQLite's primary result code for a broken constraint (a unique index, a primary key). */
const SQLITE_CONSTRAINT = 19;

const isConstraint = (error: unknown): boolean => {
  const code = (error as { errcode?: unknown } | null)?.errcode;
  return typeof code === "number" && (code & 0xff) === SQLITE_CONSTRAINT;
};

const parseRows = <T>(rows: Record<string, unknown>[], parse: (v: unknown) => T): T[] =>
  rows.map((row) => parse(JSON.parse(String(row.data))));

/**
 * `<home>/harden-verification.db`: the fork's own SQLite file, made and versioned as the compute
 * ledger is (`sandboxes/ledger-db.ts`), never a Drizzle migration in `codeden.db`. Opened on
 * first use, mode 0600. A file that is foreign, newer, unreadable, or made here and now gone is
 * never replaced on its own: `status()` names the cause, every read and write throws
 * `VerificationRecordUnavailable`, and it is tried again on the next use, so a file put back
 * works at once. Only `startNew()`, a person's action, sets it aside; nothing here deletes one.
 */
export class VerificationRecordDb {
  readonly file: string;
  private readonly marker: string;
  private db: DatabaseSync | null = null;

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

  private writeMarker(): void {
    const value: VerificationRecordMarkerFile = { version: 1, createdAt: new Date().toISOString() };
    writeJsonFile(this.marker, value, 0o600);
  }

  private open(): DatabaseSync {
    if (this.db) return this.db;
    const exists = existsSync(this.file);
    if (!exists && existsSync(this.marker)) {
      throw new VerificationRecordUnavailable(
        "missing",
        `The verification record ${VERIFICATION_RECORD_FILE} is missing. ${OFFER}`,
      );
    }
    let db: DatabaseSync | undefined;
    try {
      db = new DatabaseSync(this.file);
      const tables = db
        .prepare("SELECT name FROM sqlite_master WHERE type = 'table'")
        .all()
        .map((row) => String(row.name));
      if (tables.length > 0 && !tables.includes("meta")) {
        throw new VerificationRecordUnavailable(
          "foreign",
          `${VERIFICATION_RECORD_FILE} holds another program's tables, so it was left as it is. ${OFFER}`,
        );
      }
      const row = tables.includes("meta")
        ? db.prepare("SELECT value FROM meta WHERE key = 'schema'").get()
        : undefined;
      const version = row ? Number(row.value) : null;
      if (version !== null && !(version <= VERIFICATION_SCHEMA_VERSION)) {
        throw new VerificationRecordUnavailable(
          "newer",
          `${VERIFICATION_RECORD_FILE} was made by a newer build (schema ${row?.value}), so it was left as it is. Update the app, or start a new record on the Verification page`,
        );
      }
      db.exec("BEGIN IMMEDIATE");
      try {
        for (const statement of VERIFICATION_SCHEMA) db.exec(statement);
        // An older file keeps every record; projections a newer schema added are filled from them.
        if (version !== null && version < VERIFICATION_SCHEMA_VERSION) this.replay(db);
        db.prepare("INSERT OR REPLACE INTO meta (key, value) VALUES ('schema', ?)").run(
          String(VERIFICATION_SCHEMA_VERSION),
        );
        db.exec("COMMIT");
      } catch (error) {
        db.exec("ROLLBACK");
        throw error;
      }
    } catch (error) {
      db?.close();
      if (error instanceof VerificationRecordUnavailable) throw error;
      throw new VerificationRecordUnavailable(
        "unreadable",
        `The verification record ${VERIFICATION_RECORD_FILE} can't be read (${errorMessage(error)}). ${OFFER}`,
      );
    }
    try {
      chmodSync(this.file, 0o600);
    } catch {
      // Windows: the profile's own access rules apply.
    }
    if (!exists) {
      this.writeMarker();
      this.opts.log?.(`verification: made the record ${VERIFICATION_RECORD_FILE}`);
    }
    this.db = db;
    return db;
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
      throw new VerificationRecordUnavailable(
        "unreadable",
        `The verification record couldn't be used: ${errorMessage(error)}`,
      );
    }
  }

  /**
   * Append one record and apply it to the projections in the same transaction: both are written
   * or neither is. A record that contradicts the projections (a check for an unknown run, a
   * second active run for a pull request) throws `ProjectionConflict` and leaves nothing.
   */
  append(input: VerificationRecordInput): VerificationRecord {
    const checked = VerificationRecord.parse({ ...input, seq: 1 });
    return this.use((db) => {
      db.exec("BEGIN IMMEDIATE");
      try {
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
        db.exec("COMMIT");
        return stored;
      } catch (error) {
        db.exec("ROLLBACK");
        throw error;
      }
    });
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

  /** Runs, oldest first; optionally of one project or one pull request. */
  runs(filter: { projectId?: string; prNumber?: number } = {}): VerificationRun[] {
    const { sql, args } = whereOf([
      ["project_id = ?", filter.projectId],
      ["pr_number = ?", filter.prNumber],
    ]);
    return this.use((db) =>
      parseRows(
        db.prepare(`SELECT data FROM runs${sql} ORDER BY started_at, id`).all(...args),
        (v) => VerificationRun.parse(v),
      ),
    );
  }

  /** Check results, oldest first; optionally of one project or one run. */
  checks(filter: { projectId?: string; runId?: string } = {}): VerificationCheckResult[] {
    const { sql, args } = whereOf([
      ["project_id = ?", filter.projectId],
      ["run_id = ?", filter.runId],
    ]);
    return this.use((db) =>
      parseRows(
        db.prepare(`SELECT data FROM checks${sql} ORDER BY finished_at, id`).all(...args),
        (v) => VerificationCheckResult.parse(v),
      ),
    );
  }

  /** Verification lessons as they now stand; optionally of one project. */
  lessons(projectId?: string): VerificationLesson[] {
    return this.use((db) => {
      const rows =
        projectId === undefined
          ? db.prepare("SELECT data FROM lessons ORDER BY id").all()
          : db.prepare("SELECT data FROM lessons WHERE project_id = ? ORDER BY id").all(projectId);
      return parseRows(rows, (v) => VerificationLesson.parse(v));
    });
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
    return this.use((db) => {
      db.exec("BEGIN IMMEDIATE");
      try {
        const count = this.replay(db);
        db.exec("COMMIT");
        return count;
      } catch (error) {
        db.exec("ROLLBACK");
        throw error;
      }
    });
  }

  /** Inside a transaction: empty the projections and apply every record again. */
  private replay(db: DatabaseSync): number {
    for (const table of PROJECTION_TABLES) db.exec(`DELETE FROM ${table}`);
    const records = readRecords(
      db.prepare("SELECT seq, project_id, kind, at, data FROM records ORDER BY seq").all(),
    );
    for (const record of records) project(db, record);
    return records.length;
  }

  /**
   * Start a new record (a person's action on the Verification page): a file that is there is
   * moved aside as `.set-aside-<time>` (renamed, never deleted, so its rows can be recovered by
   * hand), and an empty record is made in its place. Nothing is carried over.
   */
  startNew(now: Date): { movedTo: string | null } {
    this.close();
    let movedTo: string | null = null;
    if (existsSync(this.file)) {
      movedTo = `${this.file}.set-aside-${now.toISOString().replace(/[:.]/g, "-")}`;
      renameSync(this.file, movedTo);
    }
    const db = new DatabaseSync(this.file);
    try {
      for (const statement of VERIFICATION_SCHEMA) db.exec(statement);
      db.prepare("INSERT OR REPLACE INTO meta (key, value) VALUES ('schema', ?)").run(
        String(VERIFICATION_SCHEMA_VERSION),
      );
    } finally {
      db.close();
    }
    this.writeMarker();
    this.opts.log?.(
      `verification: started a new record${movedTo ? "; the old one was set aside" : ""}`,
    );
    return { movedTo };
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

function readRecords(rows: Record<string, unknown>[]): VerificationRecord[] {
  return rows.map((row) =>
    VerificationRecord.parse({
      seq: Number(row.seq),
      at: String(row.at),
      projectId: String(row.project_id),
      kind: String(row.kind),
      payload: JSON.parse(String(row.data)),
    }),
  );
}
