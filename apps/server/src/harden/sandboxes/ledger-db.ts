import { chmodSync, existsSync, renameSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import {
  CloudBackendId,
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

/** The sandbox name opening rows carried from a set-aside ledger are booked under. */
export const CARRIED_SANDBOX = "carried-over";

const usdOf = (value: unknown): number =>
  typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : 0;

/**
 * What a set-aside ledger file says was spent from `fromDay` on, per backend and day, read as
 * leniently as it can be (the file was refused for a reason): each row counts at the larger of
 * its cost and its bound; a row that can't be read adds nothing. `readable` is false when the
 * file can't be opened as a ledger at all.
 */
function readSpending(
  file: string,
  fromDay: string,
): { readable: boolean; rows: { backend: CloudBackendId; day: string; usd: number }[] } {
  let db: DatabaseSync | undefined;
  try {
    db = new DatabaseSync(file, { readOnly: true });
    const sums = new Map<string, { backend: CloudBackendId; day: string; usd: number }>();
    for (const row of db
      .prepare("SELECT day, backend, data FROM compute_usage WHERE day >= ?")
      .all(fromDay)) {
      const backend = CloudBackendId.safeParse(row.backend);
      const day = String(row.day);
      if (!backend.success || !/^\d{4}-\d{2}-\d{2}$/.test(day)) continue;
      let data: Record<string, unknown> = {};
      try {
        data = JSON.parse(String(row.data)) as Record<string, unknown>;
      } catch {
        continue;
      }
      const usd = Math.max(usdOf(data.costUsd), usdOf(data.boundUsd));
      const key = `${backend.data}@${day}`;
      const sum = sums.get(key) ?? { backend: backend.data, day, usd: 0 };
      sum.usd = Math.round((sum.usd + usd) * 1e6) / 1e6;
      sums.set(key, sum);
    }
    return { readable: true, rows: [...sums.values()].filter((s) => s.usd > 0) };
  } catch {
    return { readable: false, rows: [] };
  } finally {
    db?.close();
  }
}

/** One opening row: a day's spending on a backend, carried from a set-aside ledger. */
function openingRow(backend: CloudBackendId, day: string, usd: number, now: Date) {
  const at = now.toISOString();
  return ComputeUsageEntry.parse({
    id: `${CARRIED_SANDBOX}:${backend}@${day}`,
    runId: `${CARRIED_SANDBOX}:${backend}:${day}`,
    day,
    backend,
    sandbox: CARRIED_SANDBOX,
    recordId: null,
    sessionId: null,
    projectId: null,
    source: null,
    runStartedAt: at,
    runEndedAt: at,
    wallMs: 0,
    activeCpuMs: null,
    memoryGbHours: 0,
    ingressBytes: null,
    egressBytes: null,
    costUsd: usd,
    costSource: "estimated",
    priceAsOf: null,
    boundUsd: null,
  });
}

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
   * can still be recovered by hand), and a ledger is made in its place. When the old file can
   * still be opened, this month's spending in it (from `fromDay` on, per backend and day, runs
   * still going at their upper bound) is carried into the new one as opening rows, so the
   * month's cap doesn't restart from $0; `readable` says whether it could be.
   */
  startOver(
    now: Date,
    fromDay: string,
  ): { movedTo: string | null; readable: boolean; carried: Map<CloudBackendId, number> } {
    this.close();
    let movedTo: string | null = null;
    let found: ReturnType<typeof readSpending> = { readable: false, rows: [] };
    if (existsSync(this.file)) {
      movedTo = `${this.file}.set-aside-${now.toISOString().replace(/[:.]/g, "-")}`;
      renameSync(this.file, movedTo);
      found = readSpending(movedTo, fromDay);
    }
    const db = new DatabaseSync(this.file);
    const carried = new Map<CloudBackendId, number>();
    try {
      for (const statement of SCHEMA) db.exec(statement);
      db.prepare("INSERT OR REPLACE INTO meta (key, value) VALUES ('schema', ?)").run(
        String(SCHEMA_VERSION),
      );
      const insert = db.prepare(
        "INSERT OR REPLACE INTO compute_usage (id, run_id, day, backend, sandbox, session_id, data) VALUES (?, ?, ?, ?, ?, ?, ?)",
      );
      for (const { backend, day, usd } of found.rows) {
        const entry = openingRow(backend, day, usd, now);
        insert.run(
          entry.id,
          entry.runId,
          entry.day,
          backend,
          entry.sandbox,
          null,
          JSON.stringify(entry),
        );
        carried.set(backend, (carried.get(backend) ?? 0) + usd);
      }
    } finally {
      db.close();
    }
    this.made();
    this.opts.log?.(
      `sandboxes: started a new compute ledger${movedTo ? "; the old one was set aside" : ""}${found.readable ? `; this month's spending was carried over` : ""}`,
    );
    return { movedTo, readable: found.readable, carried };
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
