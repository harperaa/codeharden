import { chmodSync, existsSync, renameSync, statSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import type { VerificationRecordMarkerFile, VerificationRecordState } from "@codeden/contracts";
import { writeJsonFile } from "../../json-file";
import { errorMessage } from "../../services/errors";
import { replay, VERIFICATION_SCHEMA, VERIFICATION_SCHEMA_VERSION } from "./projections";

/**
 * Whose file `<home>/harden-verification.db` is, and how it is opened, made and set aside
 * (`docs/codeharden-verification-design.md` §6). The rules, in order:
 *
 * 1. Missing file, marker present: `missing` (history existed; never restarted silently).
 * 2. A file with no tables: new when there is no marker; `missing` when there is one.
 * 3. A file with tables is ours only with a `meta` table holding a `schema` row and a `records`
 *    table; anything else (an unversioned file, another program's `meta`) is `foreign`.
 * 4. A schema newer than this build's is `newer`. 3 and 4 are read under the same
 *    `BEGIN IMMEDIATE` as the schema statements, and a refusal rolls back, so nothing is written.
 *
 * The first open creates the file and its schema, then writes the marker. An interruption
 * between the two leaves a valid, versioned file without a marker, which the next open accepts
 * as ours (rule 3) and gives its marker before any use. The other order (marker first) would
 * turn the same interruption into a false `missing`.
 */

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

export const OFFER =
  "Put a readable copy back, or start a new record on the Verification page. Until then no verification starts and no status turns green";

/** `ROLLBACK` that never hides the error that made it necessary. */
export function rollbackQuietly(db: DatabaseSync): void {
  try {
    db.exec("ROLLBACK");
  } catch {
    // No transaction left to roll back, or the file failed: the caller rethrows the cause.
  }
}

export const missingRecord = () =>
  new VerificationRecordUnavailable(
    "missing",
    `The verification record ${VERIFICATION_RECORD_FILE} is missing. ${OFFER}`,
  );

function chmodPrivate(file: string): void {
  try {
    chmodSync(file, 0o600);
  } catch {
    // Windows: the profile's own access rules apply.
  }
}

const isFile = (path: string): boolean => {
  try {
    return statSync(path).isFile();
  } catch {
    return false;
  }
};

/** Write the marker; throws when it can't be written. */
export function writeMarker(marker: string): void {
  const value: VerificationRecordMarkerFile = { version: 1, createdAt: new Date().toISOString() };
  writeJsonFile(marker, value, 0o600);
}

function applySchema(db: DatabaseSync): void {
  for (const statement of VERIFICATION_SCHEMA) db.exec(statement);
  db.prepare("INSERT OR REPLACE INTO meta (key, value) VALUES ('schema', ?)").run(
    String(VERIFICATION_SCHEMA_VERSION),
  );
}

/**
 * Open the record file by the rules above, upgrading an older schema (every record kept, the
 * projections filled again from them), and make sure the marker exists before returning. On any
 * refusal or failure the connection is closed and `VerificationRecordUnavailable` is thrown.
 */
export function openRecordFile(
  file: string,
  marker: string,
  log?: (message: string) => void,
): DatabaseSync {
  const hasMarker = existsSync(marker);
  if (!existsSync(file) && hasMarker) throw missingRecord();
  let db: DatabaseSync | undefined;
  let made = false;
  try {
    db = new DatabaseSync(file);
    db.exec("BEGIN IMMEDIATE");
    try {
      const tables = db
        .prepare("SELECT name FROM sqlite_master WHERE type = 'table'")
        .all()
        .map((row) => String(row.name));
      let version: number | null = null;
      if (tables.length === 0) {
        if (hasMarker) throw missingRecord();
        made = true;
      } else {
        const row = tables.includes("meta")
          ? db.prepare("SELECT value FROM meta WHERE key = 'schema'").get()
          : undefined;
        if (!row || !tables.includes("records")) {
          throw new VerificationRecordUnavailable(
            "foreign",
            `${VERIFICATION_RECORD_FILE} isn't a verification record (it holds other tables), so it was left as it is. ${OFFER}`,
          );
        }
        version = Number(row.value);
        if (!(Number.isInteger(version) && version <= VERIFICATION_SCHEMA_VERSION)) {
          throw new VerificationRecordUnavailable(
            "newer",
            `${VERIFICATION_RECORD_FILE} was made by a newer build (schema ${String(row.value)}), so it was left as it is. Update the app, or start a new record on the Verification page`,
          );
        }
      }
      applySchema(db);
      // An older file keeps every record; projections a newer schema added are filled from them.
      if (version !== null && version < VERIFICATION_SCHEMA_VERSION) replay(db);
      db.exec("COMMIT");
    } catch (error) {
      rollbackQuietly(db);
      throw error;
    }
    // Only a file accepted as ours gets its mode changed; a refused one is left as it is.
    chmodPrivate(file);
    // No use without a marker: a file of ours that has none (a first open that was interrupted,
    // or a marker deleted by hand) gets it now, and a marker that can't be written refuses.
    if (!isFile(marker)) writeMarker(marker);
  } catch (error) {
    db?.close();
    if (error instanceof VerificationRecordUnavailable) throw error;
    throw new VerificationRecordUnavailable(
      "unreadable",
      `The verification record ${VERIFICATION_RECORD_FILE} can't be used (${errorMessage(error)}). ${OFFER}`,
    );
  }
  if (made) log?.(`verification: made the record ${VERIFICATION_RECORD_FILE}`);
  return db;
}

/** A set-aside name for `file` at `now` that no existing file has. */
export function setAsideName(file: string, now: Date): string {
  const base = `${file}.set-aside-${now.toISOString().replace(/[:.]/g, "-")}`;
  let name = base;
  for (let n = 2; existsSync(name); n += 1) name = `${base}-${n}`;
  return name;
}

/**
 * Move `file` aside (renamed, never deleted or overwritten) when it is there, and make an empty
 * record in its place, mode 0600 from its creation, then the marker.
 */
export function makeNewRecordFile(
  file: string,
  marker: string,
  now: Date,
): { movedTo: string | null } {
  let movedTo: string | null = null;
  if (existsSync(file)) {
    movedTo = setAsideName(file, now);
    renameSync(file, movedTo);
  }
  const db = new DatabaseSync(file);
  try {
    chmodPrivate(file);
    db.exec("BEGIN IMMEDIATE");
    try {
      applySchema(db);
      db.exec("COMMIT");
    } catch (error) {
      rollbackQuietly(db);
      throw error;
    }
  } finally {
    db.close();
  }
  chmodPrivate(file);
  writeMarker(marker);
  return { movedTo };
}
