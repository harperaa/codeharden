import { chmodSync, existsSync, renameSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import {
  ComputeUsageEntry,
  type HardenLedgerMarkerFile,
  type HardenLedgerStatus,
} from "@codeden/contracts";
import { writeJsonFile } from "../../json-file";
import { errorMessage } from "../../services/errors";

/** The compute ledger's file in the server's home (design §1, decision 15). */
export const HARDEN_LEDGER_FILE = "harden-sandboxes.db";

/** The ledger's schema version; a file with a newer one is left alone, unreadable here. */
const SCHEMA_VERSION = 1;

const SCHEMA = [
  "CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT NOT NULL)",
  `CREATE TABLE IF NOT EXISTS compute_usage (
    id TEXT PRIMARY KEY,
    run_id TEXT NOT NULL,
    day TEXT NOT NULL,
    backend TEXT NOT NULL,
    sandbox TEXT NOT NULL,
    session_id TEXT,
    data TEXT NOT NULL
  )`,
  "CREATE INDEX IF NOT EXISTS compute_usage_day ON compute_usage (day)",
  "CREATE INDEX IF NOT EXISTS compute_usage_run ON compute_usage (run_id)",
  `CREATE TABLE IF NOT EXISTS sandbox_marks (
    backend TEXT NOT NULL,
    sandbox TEXT NOT NULL,
    reason TEXT NOT NULL,
    at TEXT NOT NULL,
    PRIMARY KEY (backend, sandbox)
  )`,
];

/** Thrown when the ledger can't be read; its message is safe to show. */
export class LedgerUnavailable extends Error {}

/** A sandbox the lifecycle stopped on purpose, and why (so a restart doesn't wake it). */
export interface SandboxMark {
  backend: string;
  sandbox: string;
  reason: string;
  at: string;
}

/** Which rows to read: inclusive local days, and optionally one backend, session or sandbox. */
export interface LedgerFilter {
  fromDay?: string;
  toDay?: string;
  backend?: string;
  sessionId?: string;
  sandbox?: string;
}

export interface LedgerDbOptions {
  home: string;
  log?: (message: string) => void;
}

/** The file that says a ledger was made in this home (`HardenLedgerMarkerFile`). */
export const HARDEN_LEDGER_MARKER_FILE = "harden-sandboxes-ledger.json";

/**
 * `<home>/harden-sandboxes.db`: the fork's own SQLite file, not a Drizzle migration in
 * `codeden.db` (nothing under `apps/server/drizzle/` knows it). Opened on first use, mode 0600.
 * A file that can't be read, or one that was made and is gone, never stops the server: it is
 * reported (`status`), every read and write throws `LedgerUnavailable`, and it is tried again
 * on the next use, so a file put back works at once. Nothing here deletes a ledger.
 */
export class ComputeLedgerDb {
  readonly file: string;
  private db: DatabaseSync | null = null;

  private readonly marker: string;

  constructor(private readonly opts: LedgerDbOptions) {
    this.file = join(opts.home, HARDEN_LEDGER_FILE);
    this.marker = join(opts.home, HARDEN_LEDGER_MARKER_FILE);
  }

  /** Whether a ledger was made in this home before. A marker that can't be read says yes. */
  private madeBefore(): boolean {
    return existsSync(this.marker);
  }

  private made(): void {
    const value: HardenLedgerMarkerFile = { version: 1, createdAt: new Date().toISOString() };
    writeJsonFile(this.marker, value, 0o600);
  }

  /** Whether the ledger can be read now (opening it when it isn't yet). */
  status(): HardenLedgerStatus {
    try {
      this.open();
      return { state: "ok", reason: null };
    } catch (error) {
      const missing = !existsSync(this.file) && this.madeBefore();
      return { state: missing ? "missing" : "unreadable", reason: errorMessage(error) };
    }
  }

  private open(): DatabaseSync {
    if (this.db) return this.db;
    const exists = existsSync(this.file);
    if (!exists && this.madeBefore()) {
      throw new LedgerUnavailable(
        `The compute ledger ${HARDEN_LEDGER_FILE} is missing, so this month's sandbox spending can't be counted. Put the file back, or start a new ledger on the Sandboxes page`,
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
        throw new Error("it holds tables of something else");
      }
      const row = tables.includes("meta")
        ? db.prepare("SELECT value FROM meta WHERE key = 'schema'").get()
        : undefined;
      const version = row ? Number(row.value) : null;
      if (version !== null && version > SCHEMA_VERSION) {
        throw new Error(`it was made by a newer build (schema ${version})`);
      }
      for (const statement of SCHEMA) db.exec(statement);
      db.prepare("INSERT OR REPLACE INTO meta (key, value) VALUES ('schema', ?)").run(
        String(SCHEMA_VERSION),
      );
    } catch (error) {
      db?.close();
      throw new LedgerUnavailable(
        `The compute ledger ${HARDEN_LEDGER_FILE} can't be read (${errorMessage(error)}), so sandbox spending can't be counted. Put a readable copy back, or start a new ledger on the Sandboxes page`,
      );
    }
    try {
      chmodSync(this.file, 0o600);
    } catch {
      // Windows: the profile's own access rules apply.
    }
    if (!exists) {
      this.made();
      this.opts.log?.(`sandboxes: made the compute ledger ${HARDEN_LEDGER_FILE}`);
    }
    this.db = db;
    return db;
  }

  /** Run `work` on the open ledger; a failure closes it so the next use opens it again. */
  private use<T>(work: (db: DatabaseSync) => T): T {
    const db = this.open();
    try {
      return work(db);
    } catch (error) {
      this.close();
      throw new LedgerUnavailable(`The compute ledger couldn't be used: ${errorMessage(error)}`);
    }
  }

  /** Replace every row of the runs in `entries` with them, in one transaction. */
  replaceRuns(runIds: string[], entries: ComputeUsageEntry[]): void {
    this.use((db) => {
      db.exec("BEGIN");
      try {
        const remove = db.prepare("DELETE FROM compute_usage WHERE run_id = ?");
        for (const runId of runIds) remove.run(runId);
        const insert = db.prepare(
          "INSERT OR REPLACE INTO compute_usage (id, run_id, day, backend, sandbox, session_id, data) VALUES (?, ?, ?, ?, ?, ?, ?)",
        );
        for (const e of entries) {
          insert.run(e.id, e.runId, e.day, e.backend, e.sandbox, e.sessionId, JSON.stringify(e));
        }
        db.exec("COMMIT");
      } catch (error) {
        db.exec("ROLLBACK");
        throw error;
      }
    });
  }

  /** The rows that match, oldest day first. A row this build can't read makes it unreadable. */
  rows(filter: LedgerFilter = {}): ComputeUsageEntry[] {
    return this.use((db) => {
      const where: string[] = [];
      const args: string[] = [];
      const add = (sql: string, value: string | undefined) => {
        if (value === undefined) return;
        where.push(sql);
        args.push(value);
      };
      add("day >= ?", filter.fromDay);
      add("day <= ?", filter.toDay);
      add("backend = ?", filter.backend);
      add("session_id = ?", filter.sessionId);
      add("sandbox = ?", filter.sandbox);
      const sql = `SELECT data FROM compute_usage${where.length ? ` WHERE ${where.join(" AND ")}` : ""} ORDER BY day, id`;
      return db
        .prepare(sql)
        .all(...args)
        .map((row) => ComputeUsageEntry.parse(JSON.parse(String(row.data))));
    });
  }

  /** The run ids already booked as finished, among `runIds`. */
  finishedRuns(runIds: string[]): Set<string> {
    if (runIds.length === 0) return new Set();
    const rows = this.use((db) => {
      const marks = runIds.map(() => "?").join(", ");
      return db
        .prepare(`SELECT run_id, data FROM compute_usage WHERE run_id IN (${marks})`)
        .all(...runIds);
    });
    const done = new Set<string>();
    for (const row of rows) {
      const entry = ComputeUsageEntry.safeParse(JSON.parse(String(row.data)));
      if (entry.success && entry.data.runEndedAt !== null) done.add(entry.data.runId);
    }
    return done;
  }

  mark(mark: SandboxMark): void {
    this.use((db) =>
      db
        .prepare(
          "INSERT OR REPLACE INTO sandbox_marks (backend, sandbox, reason, at) VALUES (?, ?, ?, ?)",
        )
        .run(mark.backend, mark.sandbox, mark.reason, mark.at),
    );
  }

  unmark(backend: string, sandbox: string): void {
    this.use((db) =>
      db
        .prepare("DELETE FROM sandbox_marks WHERE backend = ? AND sandbox = ?")
        .run(backend, sandbox),
    );
  }

  marks(): SandboxMark[] {
    return this.use((db) =>
      db
        .prepare("SELECT backend, sandbox, reason, at FROM sandbox_marks")
        .all()
        .map((row) => ({
          backend: String(row.backend),
          sandbox: String(row.sandbox),
          reason: String(row.reason),
          at: String(row.at),
        })),
    );
  }

  /**
   * Start a new ledger: a file that is there is moved aside (renamed, never deleted, so its rows
   * can still be recovered by hand), and an empty ledger is made in its place.
   */
  startOver(now: Date): { movedTo: string | null } {
    this.close();
    let movedTo: string | null = null;
    if (existsSync(this.file)) {
      movedTo = `${this.file}.set-aside-${now.toISOString().replace(/[:.]/g, "-")}`;
      renameSync(this.file, movedTo);
    }
    const db = new DatabaseSync(this.file);
    for (const statement of SCHEMA) db.exec(statement);
    db.prepare("INSERT OR REPLACE INTO meta (key, value) VALUES ('schema', ?)").run(
      String(SCHEMA_VERSION),
    );
    db.close();
    this.made();
    this.opts.log?.(
      `sandboxes: started a new compute ledger${movedTo ? "; the old one was set aside" : ""}`,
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
