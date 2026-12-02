import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import type { ProdPreviewMigrations } from "@codeden/contracts";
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

/** The migrations of a checkout (`apps/server/drizzle/<name>/migration.sql`), sorted. */
export function branchMigrations(worktree: string): MigrationEntry[] | null {
  const dir = join(worktree, "apps", "server", "drizzle");
  try {
    return readdirSync(dir, { withFileTypes: true })
      .filter((e) => e.isDirectory() && existsSync(join(dir, e.name, "migration.sql")))
      .map((e) => e.name)
      .sort()
      .map((name) => ({
        name,
        hash: migrationHash(readFileSync(join(dir, name, "migration.sql")).toString()),
      }));
  } catch {
    return null;
  }
}

/**
 * The migrations a database has had, in the order applied, read through a read-only connection.
 * Null when it can't be opened, or a row has no name or hash.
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
