import { randomUUID } from "node:crypto";
import {
  chmodSync,
  existsSync,
  linkSync,
  readFileSync,
  renameSync,
  statSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { VerificationRecordMarkerFile, type VerificationRecordState } from "@codeden/contracts";
import { writeJsonFile } from "../../json-file";
import { errorMessage } from "../../services/errors";
import { type FileIdentity, foreignReason, type MarkerState, ownsRecord } from "./ownership";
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
 * 5. Whose record it is: `ownsRecord` (`ownership.ts`), the one rule, which the import from a
 *    set-aside file (`lesson-import.ts`) uses too. `own` is opened; `legacy` (no id, at this
 *    path, no marker naming an id) is adopted, a new id stamped into the file and the marker;
 *    `finish` (no id, at this path, a marker naming one) is an adoption that stopped, finished
 *    with the marker's id; `foreign` is refused and left as it is.
 *
 * A new file is made as a `legacy` one and adopted like any other: its schema is committed with
 * no id, then the marker naming the id is written and the file's id committed after it
 * (`adopt`). A stop before the marker leaves a file with no id and no marker (adopted next
 * time); a stop between the two leaves the marker naming the id beside a file with none
 * (finished next time). Writing the file's id first would leave an id-bearing file with no
 * marker, which the rule refuses.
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

/** What this home's marker says (`MarkerState`). */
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

/** The `meta` key of a record's id (rule 5). */
const RECORD_ID_KEY = "record_id";

/** What a file with tables is, by rules 3 and 4, and its id (rule 5). Reads only. */
export type RecordShape =
  | { kind: "foreign" }
  | { kind: "newer"; schema: string }
  | { kind: "ours"; version: number; recordId: string | null };

/** The id a file's shape gives `ownsRecord`: a file that isn't readable as ours has none to give. */
export function identityOf(shape: RecordShape): FileIdentity {
  if (shape.kind !== "ours") return { kind: "unreadable" };
  return shape.recordId === null ? { kind: "none" } : { kind: "id", id: shape.recordId };
}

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

/** The schema at this build's version. Never writes an id: only `adopt` does. */
function applySchema(db: DatabaseSync): void {
  for (const statement of VERIFICATION_SCHEMA) db.exec(statement);
  db.prepare("INSERT OR REPLACE INTO meta (key, value) VALUES ('schema', ?)").run(
    String(VERIFICATION_SCHEMA_VERSION),
  );
}

const markerBytes = (marker: string): Buffer | null =>
  isFile(marker) ? readFileSync(marker) : null;

/** Put the marker back as it was before a failed adoption (best effort: the cause is rethrown). */
function restoreMarker(marker: string, before: Buffer | null): void {
  try {
    if (before === null) unlinkSync(marker);
    else writeFileSync(marker, before, { mode: 0o600 });
  } catch {
    // Nothing more can be done here; the next open decides by what is there.
  }
}

/**
 * Adopt a file `ownsRecord` called `legacy`: a new id goes into its `meta` and into the marker,
 * in one transaction that commits only after the marker is written. A marker that can't be
 * written rolls the id back, so the file stays as it was; a commit that fails after the marker was
 * written puts the marker back. A stop between the marker and the commit leaves a marker naming
 * the id beside the file with none, which the next open finishes (`finishId`: the marker's id,
 * stamped into the file, the marker left as it is). Returns the id.
 */
function adopt(db: DatabaseSync, marker: string, finishId?: string): string {
  const id = finishId ?? randomUUID();
  const before = finishId ? null : markerBytes(marker);
  db.exec("BEGIN IMMEDIATE");
  try {
    if (db.prepare("SELECT value FROM meta WHERE key = ?").get(RECORD_ID_KEY)) {
      throw new Error("the record gained an id while it was being adopted");
    }
    db.prepare("INSERT INTO meta (key, value) VALUES (?, ?)").run(RECORD_ID_KEY, id);
    if (!finishId) writeMarker(marker, id);
  } catch (error) {
    rollbackQuietly(db);
    throw error;
  }
  try {
    db.exec("COMMIT");
  } catch (error) {
    rollbackQuietly(db);
    if (!finishId) restoreMarker(marker, before);
    throw error;
  }
  return id;
}

const notOurs = (why: string) =>
  new VerificationRecordUnavailable(
    "foreign",
    `${VERIFICATION_RECORD_FILE} ${why}, so it was left as it is. ${OFFER}`,
  );

/**
 * Open the record file by the rules above, upgrading an older schema (every record kept, the
 * projections filled again from them). Whose file it is comes from `ownsRecord` alone, decided
 * before anything is written: `own` is opened, `legacy` is adopted, `finish` has its interrupted
 * adoption finished, `foreign` is refused. On any refusal or failure the connection is closed and
 * `VerificationRecordUnavailable` is thrown.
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
  let ownership: ReturnType<typeof ownsRecord>;
  try {
    db = new DatabaseSync(file);
    db.exec("BEGIN IMMEDIATE");
    try {
      const tables = tablesOf(db);
      let version: number | null = null;
      let identity: FileIdentity = { kind: "none" };
      if (tables.length === 0) {
        if (hasMarker) throw missingRecord();
        made = true;
      } else {
        const shape = readShape(db, tables);
        if (shape.kind === "newer") {
          throw new VerificationRecordUnavailable(
            "newer",
            `${VERIFICATION_RECORD_FILE} was made by a newer build (schema ${shape.schema}), so it was left as it is. Update the app, or start a new record on the Verification page`,
          );
        }
        identity = identityOf(shape);
        if (shape.kind === "ours") version = shape.version;
      }
      ownership = ownsRecord(markerState, identity, "home");
      if (ownership === "foreign") throw notOurs(foreignReason(markerState, identity));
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
    // No use of a legacy file before it is adopted; a marker that can't be written refuses. An
    // adoption that stopped after its marker is finished with the id that marker names.
    if (ownership === "legacy") adopt(db, marker);
    if (ownership === "finish" && markerState.kind === "named") adopt(db, marker, markerState.id);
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

/** The points between Start a new record's steps, where a test may stop it (`makeNewRecordFile`). */
export type ResetStep = "moved-aside" | "marker-written" | "file-created";

/**
 * Move `file` aside (`moveAside`: never deleted, never over another file) when it is there, then
 * write the marker naming a new id, then make the empty record in its place, mode 0600 from its
 * creation, with its schema and that id committed together. `oldMarker` is what the marker said
 * before: whether the set-aside file is this home's record is
 * `ownsRecord(oldMarker, <its id>, "set-aside")`.
 *
 * The order is what makes a stop safe. The replacement never exists without its id: before its
 * commit it is missing or has no tables, which beside a marker is `missing`, so nothing is
 * adopted or finished into it and Start a new record can simply be run again. (Making the file
 * first and its marker after would leave an empty file with no id beside the old marker, which
 * `finish` would stamp with the old record's id.) `stop` is for tests: called at each point
 * between the steps, a throw there stops the reset as a crash would.
 */
export function makeNewRecordFile(
  file: string,
  marker: string,
  now: Date,
  stop?: (step: ResetStep) => void,
): { movedTo: string | null; oldMarker: MarkerState } {
  const oldMarker = readMarker(marker);
  let movedTo: string | null = null;
  if (existsSync(file)) movedTo = moveAside(file, now);
  stop?.("moved-aside");
  const id = randomUUID();
  writeMarker(marker, id);
  stop?.("marker-written");
  const db = new DatabaseSync(file);
  try {
    chmodPrivate(file);
    db.exec("BEGIN IMMEDIATE");
    try {
      applySchema(db);
      db.prepare("INSERT INTO meta (key, value) VALUES (?, ?)").run(RECORD_ID_KEY, id);
      stop?.("file-created");
      db.exec("COMMIT");
    } catch (error) {
      rollbackQuietly(db);
      throw error;
    }
  } finally {
    db.close();
  }
  chmodPrivate(file);
  return { movedTo, oldMarker };
}
