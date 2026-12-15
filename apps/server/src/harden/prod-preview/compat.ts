import { existsSync, lstatSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { Worker } from "node:worker_threads";
import type { ProdPreviewMigrations } from "@codeden/contracts";
import { isRegularFile, readPlainFile } from "../../services/harden/plain-file";
import { type MigrationEntry, migrationHash } from "./commit-facts";

/**
 * Whether a database can be handed to the built branch (`docs/codeharden-prod-preview.md`,
 * "Database and state compatibility"): its applied migrations against the branch's, by name and
 * by content. Drizzle records each applied migration's folder name in `__drizzle_migrations.name`
 * and the SHA-256 of its SQL text in `hash`.
 */

/** The outcome, with the message the dialog shows. */
export interface MigrationCompat {
  result: ProdPreviewMigrations;
  /** Migrations the copy gets when the preview starts (`ahead`). */
  newer: number;
  message: string | null;
}

const same = (a: MigrationEntry, b: MigrationEntry | undefined) =>
  b !== undefined && a.name === b.name && a.hash === b.hash;

/** Compare two lists of migrations, oldest first, by name and content. */
export function compareMigrations(
  applied: readonly MigrationEntry[] | null,
  branch: readonly MigrationEntry[] | null,
): MigrationCompat {
  if (!applied || !branch || branch.length === 0) {
    return {
      result: "unknown",
      newer: 0,
      message: !branch?.length
        ? "The branch's database migrations couldn't be read."
        : "Your database's applied migrations couldn't be read.",
    };
  }
  const prefix = (a: readonly MigrationEntry[], b: readonly MigrationEntry[]) =>
    a.every((m, i) => same(m, b[i]));
  if (applied.length === branch.length && prefix(applied, branch)) {
    return { result: "same", newer: 0, message: null };
  }
  if (applied.length < branch.length && prefix(applied, branch)) {
    const newer = branch.length - applied.length;
    return {
      result: "ahead",
      newer,
      message: `The branch has ${newer} database migration${newer === 1 ? "" : "s"} your database hasn't had. The copy is migrated when the preview starts; your database is untouched.`,
    };
  }
  if (branch.length < applied.length && prefix(branch, applied)) {
    return {
      result: "behind",
      newer: 0,
      message:
        "The branch is older than your database (it lacks migrations your database already has), so it can't open a copy of it. Use an empty home, or update the branch from the base branch first.",
    };
  }
  const changed = applied.find((m, i) => branch[i]?.name === m.name && branch[i]?.hash !== m.hash);
  return {
    result: "forked",
    newer: 0,
    message: changed
      ? `The branch changed the database migration ${changed.name}, which your database already had, so it can't open a copy of it. Use an empty home, or update the branch from the base branch first.`
      : "The branch's database migrations and your database's have gone different ways, so it can't open a copy of it. Use an empty home, or update the branch from the base branch first.",
  };
}

/**
 * The migrations of a checkout on disk (`apps/server/drizzle/<name>/migration.sql`), sorted; null
 * when one can't be read. Each is read only as a plain file (`readPlainFile`). The app's checks
 * read a commit's migrations through git instead (`migrationsAtCommit`); this is the tests' view
 * of this repository.
 */
export function branchMigrations(worktree: string): MigrationEntry[] | null {
  const dir = join(worktree, "apps", "server", "drizzle");
  try {
    const names = readdirSync(dir, { withFileTypes: true })
      .filter((e) => e.isDirectory() && isRegularFile(join(dir, e.name, "migration.sql")))
      .map((e) => e.name)
      .sort();
    const entries: MigrationEntry[] = [];
    for (const name of names) {
      const text = readPlainFile(join(dir, name, "migration.sql"));
      if (text === null) return null;
      entries.push({ name, hash: migrationHash(text) });
    }
    return entries;
  } catch {
    return null;
  }
}

/** How long the worker reading a kept home's database may take. */
export const KEPT_DB_TIMEOUT_MS = 5_000;

/** The worker's code: a plain string, so no bundler renames what it needs. */
const KEPT_DB_JOB = `
const { parentPort, workerData } = require("node:worker_threads");
const { DatabaseSync } = require("node:sqlite");
let db;
try {
  db = new DatabaseSync(workerData.file, { readOnly: true });
  const rows = db.prepare("SELECT name, hash FROM __drizzle_migrations ORDER BY id").all();
  parentPort.postMessage({ ok: true, rows: rows.map((r) => ({ name: r.name, hash: r.hash })) });
} catch (error) {
  parentPort.postMessage({ ok: false });
} finally {
  try { db && db.close(); } catch {}
}
`;

/**
 * Whether a kept home's database is there: "absent" (never started, nothing to compare), "file"
 * (it and the files SQLite opens beside it are plain files or absent), or "other" (a link, a
 * named pipe or anything else in a place SQLite would open, which the app never opens).
 */
export function keptDbKind(file: string): "absent" | "file" | "other" {
  let main: ReturnType<typeof lstatSync>;
  try {
    main = lstatSync(file);
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "ENOENT" ? "absent" : "other";
  }
  if (!main.isFile()) return "other";
  for (const beside of [`${file}-wal`, `${file}-shm`, `${file}-journal`]) {
    try {
      if (!lstatSync(beside).isFile()) return "other";
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") return "other";
    }
  }
  return "file";
}

/**
 * The migrations of a kept home's database, read the way the copy is made: in a worker thread,
 * read-only, for at most `timeoutMs`, and only when it is a plain file (`keptDbKind`). That file was
 * written by the earlier preview's own code, so it is never opened on the server's own thread.
 * Null when it isn't a plain file, can't be read in time, or a row has no name or hash.
 */
export function keptMigrations(
  file: string,
  timeoutMs = KEPT_DB_TIMEOUT_MS,
): Promise<MigrationEntry[] | null> {
  if (keptDbKind(file) !== "file") return Promise.resolve(null);
  return new Promise((resolve) => {
    const worker = new Worker(KEPT_DB_JOB, { eval: true, workerData: { file } });
    let done = false;
    const finish = (value: MigrationEntry[] | null) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      void worker.terminate();
      resolve(value);
    };
    const timer = setTimeout(() => finish(null), timeoutMs);
    worker.once("message", (message: { ok: boolean; rows?: Array<Record<string, unknown>> }) => {
      const rows = message.ok ? (message.rows ?? []) : null;
      const valid = (v: unknown): v is string => typeof v === "string" && v.length > 0;
      if (!rows || rows.some((r) => !valid(r.name) || !valid(r.hash))) return finish(null);
      finish(rows.map((r) => ({ name: r.name as string, hash: r.hash as string })));
    });
    worker.once("error", () => finish(null));
    worker.once("exit", () => finish(null));
  });
}

/**
 * The migrations a database has had, in the order applied, read through a read-only connection.
 * Null when it can't be opened, or a row has no name or hash. For the app's own database only;
 * a kept home's is read with `keptMigrations`.
 */
export function appliedMigrations(dbFile: string): MigrationEntry[] | null {
  if (!existsSync(dbFile)) return null;
  let db: DatabaseSync | undefined;
  try {
    db = new DatabaseSync(dbFile, { readOnly: true });
    const rows = db.prepare("SELECT name, hash FROM __drizzle_migrations ORDER BY id").all();
    const entries = rows.map((row) => ({ name: row.name, hash: row.hash }));
    const valid = (v: unknown): v is string => typeof v === "string" && v.length > 0;
    if (entries.some((e) => !valid(e.name) || !valid(e.hash))) return null;
    return entries as MigrationEntry[];
  } catch {
    return null;
  } finally {
    db?.close();
  }
}
