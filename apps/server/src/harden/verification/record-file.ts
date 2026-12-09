import { randomUUID } from "node:crypto";
import {
  chmodSync,
  existsSync,
  linkSync,
  readFileSync,
  renameSync,
  statSync,
  unlinkSync,
} from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { VerificationRecordMarkerFile, type VerificationRecordState } from "@codeden/contracts";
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
 * 5. Each record has an id, kept in its `meta` (`record_id`) and in the marker
 *    (`identityProblem`). When the marker names one, a file with another id, or none, is
 *    `foreign`: the same shape isn't enough. A marker that is there but names none (written
 *    before ids existed, or unreadable) is migrated only beside a file that has no id either: the
 *    next open gives both the same new id. A file that already has an id beside such a marker is
 *    `foreign`.
 *
 * Rules 3 to 5 are `readShape` plus the id comparison, and the import from a set-aside file
 * (`lesson-import.ts`) applies the same ones before it reads anything.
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

/** Write the marker, naming the record's id; throws when it can't be written. */
export function writeMarker(marker: string, recordId: string): void {
  const value: VerificationRecordMarkerFile = {
    version: 1,
    createdAt: new Date().toISOString(),
    recordId,
  };
  writeJsonFile(marker, value, 0o600);
}

/**
 * What the marker says: none there; written before ids existed (`legacy`, valid but naming no
 * id); `unreadable` (there, but not a marker this build can read); or the id it names.
 */
export type MarkerState =
  | { kind: "absent" }
  | { kind: "legacy" }
  | { kind: "unreadable" }
  | { kind: "named"; id: string };

export function readMarker(marker: string): MarkerState {
  // Not a file (nothing there, or a folder in its place): no marker. The open then has to write
  // one, and a place it can't write refuses the record.
  if (!isFile(marker)) return { kind: "absent" };
  try {
    const parsed = VerificationRecordMarkerFile.safeParse(JSON.parse(readFileSync(marker, "utf8")));
    if (!parsed.success) return { kind: "unreadable" };
    return parsed.data.recordId ? { kind: "named", id: parsed.data.recordId } : { kind: "legacy" };
  } catch {
    return { kind: "unreadable" };
  }
}

/** The record id the marker names; null when it names none or can't be read. */
export function readMarkerId(marker: string): string | null {
  const state = readMarker(marker);
  return state.kind === "named" ? state.id : null;
}

/**
 * Rule 5 for a file of ours by shape: null when it is this home's record, else why not. A marker
 * that names an id needs exactly that id. A marker that is there but names none (from before ids,
 * or unreadable) can only stand beside a file from before ids too: a file that already has an id
 * was made by an open that wrote it into a marker, so it isn't the record this marker was for.
 * With no marker at all (a first open interrupted before the marker) the file is taken as ours.
 */
export function identityProblem(marker: MarkerState, fileId: string | null): string | null {
  if (marker.kind === "named") {
    return fileId === marker.id
      ? null
      : "isn't this home's verification record (another record's id, or none)";
  }
  if (marker.kind === "absent" || fileId === null) return null;
  return "has a record id this home's marker doesn't name, so it isn't this home's verification record";
}

/** The `meta` key of a record's id (rule 5). */
const RECORD_ID_KEY = "record_id";

/** What a file with tables is, by rules 3 and 4, and its id (rule 5). Reads only. */
export type RecordShape =
  | { kind: "foreign" }
  | { kind: "newer"; schema: string }
  | { kind: "ours"; version: number; recordId: string | null };

export function readShape(db: DatabaseSync, tables: readonly string[]): RecordShape {
  const meta = (key: string) =>
    tables.includes("meta")
      ? db.prepare("SELECT value FROM meta WHERE key = ?").get(key)
      : undefined;
  const schema = meta("schema");
  if (!schema || !tables.includes("records")) return { kind: "foreign" };
  const version = Number(schema.value);
  if (!(Number.isInteger(version) && version <= VERIFICATION_SCHEMA_VERSION)) {
    return { kind: "newer", schema: String(schema.value) };
  }
  const id = meta(RECORD_ID_KEY);
  return { kind: "ours", version, recordId: id ? String(id.value) : null };
}

/** The names of a file's tables. */
export function tablesOf(db: DatabaseSync): string[] {
  return db
    .prepare("SELECT name FROM sqlite_master WHERE type = 'table'")
    .all()
    .map((row) => String(row.name));
}

/** The schema at this build's version, and an id when the file has none yet; returns the id. */
function applySchema(db: DatabaseSync): string {
  for (const statement of VERIFICATION_SCHEMA) db.exec(statement);
  db.prepare("INSERT OR REPLACE INTO meta (key, value) VALUES ('schema', ?)").run(
    String(VERIFICATION_SCHEMA_VERSION),
  );
  db.prepare("INSERT OR IGNORE INTO meta (key, value) VALUES (?, ?)").run(
    RECORD_ID_KEY,
    randomUUID(),
  );
  const row = db.prepare("SELECT value FROM meta WHERE key = ?").get(RECORD_ID_KEY);
  return String(row?.value);
}

const notOurs = (why: string) =>
  new VerificationRecordUnavailable(
    "foreign",
    `${VERIFICATION_RECORD_FILE} ${why}, so it was left as it is. ${OFFER}`,
  );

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
  const markerState = readMarker(marker);
  let db: DatabaseSync | undefined;
  let made = false;
  let recordId: string;
  try {
    db = new DatabaseSync(file);
    db.exec("BEGIN IMMEDIATE");
    try {
      const tables = tablesOf(db);
      let version: number | null = null;
      if (tables.length === 0) {
        if (hasMarker) throw missingRecord();
        made = true;
      } else {
        const shape = readShape(db, tables);
        if (shape.kind === "foreign") throw notOurs("isn't a verification record");
        if (shape.kind === "newer") {
          throw new VerificationRecordUnavailable(
            "newer",
            `${VERIFICATION_RECORD_FILE} was made by a newer build (schema ${shape.schema}), so it was left as it is. Update the app, or start a new record on the Verification page`,
          );
        }
        // Rule 5: the same shape isn't enough; the file's id must be the one the marker allows.
        const problem = identityProblem(markerState, shape.recordId);
        if (problem) throw notOurs(problem);
        version = shape.version;
      }
      recordId = applySchema(db);
      // An older file keeps every record; projections a newer schema added are filled from them.
      if (version !== null && version < VERIFICATION_SCHEMA_VERSION) replay(db);
      db.exec("COMMIT");
    } catch (error) {
      rollbackQuietly(db);
      throw error;
    }
    // Only a file accepted as ours gets its mode changed; a refused one is left as it is.
    chmodPrivate(file);
    // No use without a marker naming this record: a file of ours whose marker is missing (a
    // first open that was interrupted, a marker deleted by hand) or names no id yet (written
    // before ids existed) gets it now, and a marker that can't be written refuses.
    if (!isFile(marker) || markerState.kind !== "named") writeMarker(marker, recordId);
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
  const base = setAsideBase(file, now);
  let name = base;
  for (let n = 2; existsSync(name); n += 1) name = `${base}-${n}`;
  return name;
}

const setAsideBase = (file: string, now: Date) =>
  `${file}.set-aside-${now.toISOString().replace(/[:.]/g, "-")}`;

const codeOf = (error: unknown) => (error as { code?: unknown } | null)?.code;

/** Errors that mean the file system can't make a hard link here (not that the name is taken). */
const NO_HARD_LINKS = new Set(["EPERM", "ENOTSUP", "EOPNOTSUPP", "EXDEV", "ENOSYS"]);

/**
 * Move `file` to the first free set-aside name for `now`, never replacing a file that is there.
 * The move is a hard link to the new name, which fails with `EEXIST` when the name is taken (then
 * the next `-n` suffix is tried), followed by removing the old name: the content is never
 * removed, only the name `file`. Where the file system has no hard links (`EPERM`, `ENOTSUP`,
 * `EXDEV` and the like), it falls back to choosing a free name and renaming, which can't rule out
 * another process creating that name in between. `link` is injectable for tests.
 */
export function moveAside(
  file: string,
  now: Date,
  link: (from: string, to: string) => void = linkSync,
): string {
  const base = setAsideBase(file, now);
  for (let n = 1; ; n += 1) {
    const name = n === 1 ? base : `${base}-${n}`;
    try {
      link(file, name);
    } catch (error) {
      const code = codeOf(error);
      if (code === "EEXIST") continue;
      if (typeof code === "string" && NO_HARD_LINKS.has(code)) {
        const free = setAsideName(file, now);
        renameSync(file, free);
        return free;
      }
      throw error;
    }
    unlinkSync(file);
    return name;
  }
}

/**
 * Move `file` aside (`moveAside`: never deleted, never over another file) when it is there, and
 * make an empty record in its place, mode 0600 from its creation, then the marker naming it.
 * `movedId` is the id the old marker named: the set-aside file is this home's record only when
 * it holds that id (null: nothing can be confirmed, so nothing is imported from it).
 */
export function makeNewRecordFile(
  file: string,
  marker: string,
  now: Date,
): { movedTo: string | null; movedId: string | null } {
  const movedId = readMarkerId(marker);
  let movedTo: string | null = null;
  if (existsSync(file)) movedTo = moveAside(file, now);
  const db = new DatabaseSync(file);
  let recordId: string;
  try {
    chmodPrivate(file);
    db.exec("BEGIN IMMEDIATE");
    try {
      recordId = applySchema(db);
      db.exec("COMMIT");
    } catch (error) {
      rollbackQuietly(db);
      throw error;
    }
  } finally {
    db.close();
  }
  chmodPrivate(file);
  writeMarker(marker, recordId);
  return { movedTo, movedId: movedTo ? movedId : null };
}
