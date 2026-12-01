import { existsSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import type { ProdPreviewMigrations } from "@codeden/contracts";

/**
 * Whether a database can be handed to the built branch (`docs/codeharden-prod-preview.md`,
 * "Database and state compatibility"): its applied migrations against the branch's, by name.
 * Drizzle records each applied migration's folder name in `__drizzle_migrations.name`.
 */

/** The outcome, with the message the dialog shows. */
export interface MigrationCompat {
  result: ProdPreviewMigrations;
  /** Migrations the copy gets when the preview starts (`ahead`). */
  newer: number;
  message: string | null;
}

/** Compare two lists of migration names, oldest first. */
export function compareMigrations(
  applied: readonly string[] | null,
  branch: readonly string[] | null,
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
  const prefix = (a: readonly string[], b: readonly string[]) =>
    a.every((name, i) => b[i] === name);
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
  return {
    result: "forked",
    newer: 0,
    message:
      "The branch's database migrations and your database's have gone different ways, so it can't open a copy of it. Use an empty home, or update the branch from the base branch first.",
  };
}

/** The migration folders of a checkout (`apps/server/drizzle/<name>/migration.sql`), sorted. */
export function branchMigrations(worktree: string): string[] | null {
  const dir = join(worktree, "apps", "server", "drizzle");
  try {
    return readdirSync(dir, { withFileTypes: true })
      .filter((e) => e.isDirectory() && existsSync(join(dir, e.name, "migration.sql")))
      .map((e) => e.name)
      .sort();
  } catch {
    return null;
  }
}

/**
 * The names of the migrations a database has had, in the order applied, read through a
 * read-only connection. Null when it can't be opened, or a row has no name.
 */
export function appliedMigrations(dbFile: string): string[] | null {
  if (!existsSync(dbFile)) return null;
  let db: DatabaseSync | undefined;
  try {
    db = new DatabaseSync(dbFile, { readOnly: true });
    const rows = db.prepare("SELECT name FROM __drizzle_migrations ORDER BY id").all();
    const names = rows.map((row) => row.name);
    if (names.some((n) => typeof n !== "string" || n.length === 0)) return null;
    return names as string[];
  } catch {
    return null;
  } finally {
    db?.close();
  }
}
