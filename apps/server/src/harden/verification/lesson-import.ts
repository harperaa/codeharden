import { basename } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { VerificationLesson, type VerificationStartNewResult } from "@codeden/contracts";
import { errorMessage } from "../../services/errors";
import { type FileIdentity, type MarkerState, ownsRecord } from "./ownership";
import type { VerificationRecordDb } from "./record-db";
import { identityOf, readShape, tablesOf } from "./record-file";

const NOT_CONFIRMED =
  "The set-aside file isn't confirmed as this home's verification record, so nothing was carried over from it";

/**
 * The lessons a set-aside record held, as they last stood: read from its `records` log (never
 * its projections, which an older schema may lack), with the file opened read-only. Whether
 * anything is read is `ownsRecord(oldMarker, <the file's id>, "set-aside")` alone, decided before
 * any lesson is read: only `own` is read (a file with no id is never adopted from a set-aside
 * place). A file that can't be read, isn't a verification record or was made by a newer build
 * has no id to give and is foreign. A row this build can't read is skipped and counted. Nothing
 * in the file is changed.
 */
export function readSetAsideLessons(
  path: string,
  oldMarker: MarkerState,
): {
  lessons: VerificationLesson[];
  problem: string | null;
} {
  let db: DatabaseSync | undefined;
  try {
    let identity: FileIdentity = { kind: "unreadable" };
    let unreadable: string | null = null;
    try {
      db = new DatabaseSync(path, { readOnly: true });
      const shape = readShape(db, tablesOf(db));
      identity = identityOf(shape);
      if (shape.kind === "foreign") unreadable = "The set-aside file isn't a verification record";
      if (shape.kind === "newer") unreadable = "The set-aside file was made by a newer build";
    } catch (error) {
      unreadable = `The set-aside file couldn't be read (${errorMessage(error)})`;
    }
    if (ownsRecord(oldMarker, identity, "set-aside") !== "own" || !db) {
      return { lessons: [], problem: unreadable ?? NOT_CONFIRMED };
    }
    const byId = new Map<string, VerificationLesson>();
    let skipped = 0;
    const rows = db
      .prepare(
        "SELECT data FROM records WHERE kind IN ('lesson.recorded', 'lesson.changed') ORDER BY seq",
      )
      .all();
    for (const row of rows) {
      try {
        const lesson = VerificationLesson.parse(JSON.parse(String(row.data)));
        byId.set(lesson.id, lesson);
      } catch {
        skipped += 1;
      }
    }
    return {
      lessons: [...byId.values()],
      problem: skipped > 0 ? `${skipped} lesson rows couldn't be read and were left out` : null,
    };
  } catch (error) {
    return { lessons: [], problem: `The set-aside file couldn't be read (${errorMessage(error)})` };
  } finally {
    db?.close();
  }
}

/**
 * Start a new record (a person's action): the old file is set aside by `startNew`, and the
 * lessons it held are carried over as `lesson.recorded`, each with its state kept and
 * `importedFrom` naming the set-aside file. Runs, checks and findings stay in the old file.
 */
export function startNewRecord(db: VerificationRecordDb, now: Date): VerificationStartNewResult {
  const { movedTo, oldMarker } = db.startNew(now);
  if (!movedTo) return { movedTo: null, importedLessons: 0, importProblem: null };
  const { lessons, problem } = readSetAsideLessons(movedTo, oldMarker);
  const from = basename(movedTo);
  let imported = 0;
  let failed: string | null = null;
  for (const lesson of lessons) {
    try {
      db.append({
        projectId: lesson.projectId,
        at: now.toISOString(),
        kind: "lesson.recorded",
        payload: { ...lesson, importedFrom: from },
      });
      imported += 1;
    } catch (error) {
      failed ??= errorMessage(error);
    }
  }
  const importProblem =
    [problem, failed ? `Some lessons couldn't be carried over (${failed})` : null]
      .filter(Boolean)
      .join(". ") || null;
  return { movedTo: from, importedLessons: imported, importProblem };
}
