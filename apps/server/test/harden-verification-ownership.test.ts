import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { readSetAsideLessons, startNewRecord } from "../src/harden/verification/lesson-import";
import {
  type FileIdentity,
  type Ownership,
  ownsRecord,
} from "../src/harden/verification/ownership";
import {
  VERIFICATION_RECORD_FILE,
  VERIFICATION_RECORD_MARKER_FILE,
  VerificationRecordDb,
} from "../src/harden/verification/record-db";
import {
  makeNewRecordFile,
  type ResetStep,
  readMarker,
  writeMarker,
} from "../src/harden/verification/record-file";
import { T0, vLesson } from "./support/verification-fixtures";

/**
 * Whose verification record a file is (`ownership.ts`, `docs/codeharden-verification-design.md`
 * §6), every case: this home's marker × the file's id × where the file is. Each cell checks the
 * decision, whether the file was adopted, and how many of its lessons were carried over, through
 * the real startup open and Start a new record (at the home's path) or the set-aside import.
 * `finish` is an adoption that stopped after writing its marker, finished with the marker's id.
 */

type MarkerKind = "absent" | "legacy" | "unreadable" | "named A";
type FileKind = "no id" | "id A" | "id B" | "unreadable";
type Location = "home path" | "set-aside";

const MARKERS: MarkerKind[] = ["absent", "legacy", "unreadable", "named A"];
const FILES: FileKind[] = ["no id", "id A", "id B", "unreadable"];

/** The expected decision, written out by hand: [at the home's path, set aside]. */
const EXPECTED: Record<MarkerKind, Record<FileKind, [Ownership, Ownership]>> = {
  absent: {
    "no id": ["legacy", "foreign"],
    "id A": ["foreign", "foreign"],
    "id B": ["foreign", "foreign"],
    unreadable: ["foreign", "foreign"],
  },
  legacy: {
    "no id": ["legacy", "foreign"],
    "id A": ["foreign", "foreign"],
    "id B": ["foreign", "foreign"],
    unreadable: ["foreign", "foreign"],
  },
  unreadable: {
    "no id": ["foreign", "foreign"],
    "id A": ["foreign", "foreign"],
    "id B": ["foreign", "foreign"],
    unreadable: ["foreign", "foreign"],
  },
  "named A": {
    // At the home's path: an adoption that stopped after its marker, finished with A.
    "no id": ["finish", "foreign"],
    "id A": ["own", "own"],
    "id B": ["foreign", "foreign"],
    unreadable: ["foreign", "foreign"],
  },
};

const MARKER_TEXT: Record<MarkerKind, string | null> = {
  absent: null,
  legacy: JSON.stringify({ version: 1, createdAt: T0 }),
  unreadable: "not a marker",
  "named A": JSON.stringify({ version: 1, createdAt: T0, recordId: "A" }),
};

const IDENTITY: Record<FileKind, FileIdentity> = {
  "no id": { kind: "none" },
  "id A": { kind: "id", id: "A" },
  "id B": { kind: "id", id: "B" },
  unreadable: { kind: "unreadable" },
};

const now = new Date("2026-12-06T12:00:00.000Z");
let home: string;
let scratch: string;

beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), "harden-verification-owner-"));
  scratch = mkdtempSync(join(tmpdir(), "harden-verification-owner-src-"));
});
afterEach(() => {
  rmSync(home, { recursive: true, force: true });
  rmSync(scratch, { recursive: true, force: true });
});

/** The bytes of a record file with one lesson, holding the given id (or none), or garbage. */
function recordBytes(kind: FileKind): Buffer {
  if (kind === "unreadable") {
    return Buffer.from("this is not a database, just some text that fills a page ".repeat(20));
  }
  const store = new VerificationRecordDb({ home: scratch });
  store.append({
    projectId: "p1",
    at: T0,
    kind: "lesson.recorded",
    payload: vLesson({ text: "A lesson" }),
  });
  store.close();
  const path = join(scratch, VERIFICATION_RECORD_FILE);
  const raw = new DatabaseSync(path);
  if (kind === "no id") raw.prepare("DELETE FROM meta WHERE key = 'record_id'").run();
  else raw.prepare("UPDATE meta SET value = ? WHERE key = 'record_id'").run(kind.slice(3));
  raw.close();
  return readFileSync(path);
}

/** The id a record file holds now; null when none or when it can't be read. */
function fileIdOf(path: string): string | null {
  try {
    const raw = new DatabaseSync(path, { readOnly: true });
    try {
      const row = raw.prepare("SELECT value FROM meta WHERE key = 'record_id'").get();
      return row ? String(row.value) : null;
    } finally {
      raw.close();
    }
  } catch {
    return null;
  }
}

const read = (path: string) => (existsSync(path) ? readFileSync(path) : null);

interface Outcome {
  decision: Ownership;
  adopted: boolean;
  imported: number;
}

function runCell(marker: MarkerKind, kind: FileKind, location: Location): Outcome {
  const markerPath = join(home, VERIFICATION_RECORD_MARKER_FILE);
  const text = MARKER_TEXT[marker];
  if (text !== null) writeFileSync(markerPath, text);
  const bytes = recordBytes(kind);
  const path =
    location === "home path"
      ? join(home, VERIFICATION_RECORD_FILE)
      : join(home, `${VERIFICATION_RECORD_FILE}.set-aside-2026-12-01T00-00-00-000Z`);
  writeFileSync(path, bytes);
  const markerState = readMarker(markerPath);
  const decision = ownsRecord(
    markerState,
    IDENTITY[kind],
    location === "home path" ? "home" : "set-aside",
  );

  if (location === "set-aside") {
    const { lessons } = readSetAsideLessons(path, markerState);
    // Nothing set aside is ever adopted or changed.
    expect(readFileSync(path).equals(bytes)).toBe(true);
    expect(read(markerPath)?.toString() ?? null).toBe(text);
    return { decision, adopted: false, imported: lessons.length };
  }

  const store = new VerificationRecordDb({ home });
  try {
    const state = store.status().state;
    const idNow = fileIdOf(path);
    const markerNow = readMarker(markerPath);
    const adopted =
      kind === "no id" && idNow !== null && markerNow.kind === "named" && markerNow.id === idNow;
    // Finishing keeps the marker's id and the marker itself.
    if (decision === "finish") {
      expect(idNow).toBe("A");
      expect(read(markerPath)?.toString() ?? null).toBe(text);
    }
    if (decision === "foreign") {
      expect(state).not.toBe("ok");
      // A foreign file and the marker are left exactly as they were.
      expect(readFileSync(path).equals(bytes)).toBe(true);
      expect(read(markerPath)?.toString() ?? null).toBe(text);
    } else {
      expect(state).toBe("ok");
    }
    const { importedLessons } = startNewRecord(store, now);
    return { decision, adopted, imported: importedLessons };
  } finally {
    store.close();
  }
}

describe("an adoption that stops between the marker and the file's commit", () => {
  it("is finished at the next open: the same record, with its lessons", () => {
    const path = join(home, VERIFICATION_RECORD_FILE);
    const markerPath = join(home, VERIFICATION_RECORD_MARKER_FILE);
    // This home's record from before ids: a lesson, no id, a marker naming none.
    writeFileSync(path, recordBytes("no id"));
    writeFileSync(markerPath, MARKER_TEXT.legacy ?? "");

    // Adoption's own steps, stopped after the marker: the connection closes with the id never
    // committed, as when the process ends there, and SQLite rolls the id back.
    const raw = new DatabaseSync(path);
    raw.exec("BEGIN IMMEDIATE");
    raw.prepare("INSERT INTO meta (key, value) VALUES ('record_id', 'A')").run();
    writeMarker(markerPath, "A");
    raw.close();
    expect(fileIdOf(path)).toBeNull();
    expect(readMarker(markerPath)).toEqual({ kind: "named", id: "A" });

    const store = new VerificationRecordDb({ home });
    try {
      expect(store.status().state).toBe("ok");
      expect(fileIdOf(path)).toBe("A");
      expect(readMarker(markerPath)).toEqual({ kind: "named", id: "A" });
      expect(store.records().map((r) => r.kind)).toEqual(["lesson.recorded"]);
      expect(store.lessons("p1").map((l) => l.text)).toEqual(["A lesson"]);

      const result = startNewRecord(store, now);
      expect(result).toMatchObject({ importedLessons: 1, importProblem: null });
      expect(store.lessons("p1").map((l) => l.text)).toEqual(["A lesson"]);
    } finally {
      store.close();
    }
  });
});

describe("Start a new record that stops between its steps", () => {
  it("leaves no replacement holding the old id, and runs again to a consistent new pair", () => {
    const steps: ResetStep[] = ["moved-aside", "marker-written", "file-created"];
    for (const step of steps) {
      const dir = mkdtempSync(join(home, "reset-"));
      const path = join(dir, VERIFICATION_RECORD_FILE);
      const markerPath = join(dir, VERIFICATION_RECORD_MARKER_FILE);
      const first = new VerificationRecordDb({ home: dir });
      first.append({
        projectId: "p1",
        at: T0,
        kind: "lesson.recorded",
        payload: vLesson({ text: "A lesson" }),
      });
      first.close();
      const oldMarker = readMarker(markerPath);
      if (oldMarker.kind !== "named") throw new Error("the first open names its record");

      expect(() =>
        makeNewRecordFile(path, markerPath, now, (at) => {
          if (at === step) throw new Error(`stopped at ${step}`);
        }),
      ).toThrow(`stopped at ${step}`);

      // Reopened: no replacement was adopted or finished with the old id; the record is missing.
      const store = new VerificationRecordDb({ home: dir });
      try {
        expect(store.status().state, step).toBe("missing");
        expect(fileIdOf(path), step).toBeNull();
        // The set-aside file is untouched and still the old marker's record.
        const aside = join(dir, `${VERIFICATION_RECORD_FILE}.set-aside-2026-12-06T12-00-00-000Z`);
        expect(fileIdOf(aside), step).toBe(oldMarker.id);
        expect(readSetAsideLessons(aside, oldMarker).lessons, step).toHaveLength(1);

        // Run again: the new pair names one new id.
        // Only the last stop left a (still empty) replacement file for the second run to set aside.
        expect(startNewRecord(store, now).movedTo !== null, step).toBe(step === "file-created");
        expect(store.status().state, step).toBe("ok");
        const marker = readMarker(markerPath);
        expect(marker.kind === "named" && marker.id !== oldMarker.id, step).toBe(true);
        expect(fileIdOf(path), step).toBe(marker.kind === "named" ? marker.id : "");
      } finally {
        store.close();
      }
    }
  });
});

describe("whose record a file is: every marker × file × location", () => {
  for (const marker of MARKERS) {
    for (const kind of FILES) {
      for (const location of ["home path", "set-aside"] as const) {
        const decision = EXPECTED[marker][kind][location === "home path" ? 0 : 1];
        const adopted = decision === "legacy" || decision === "finish";
        const imported = decision === "foreign" ? 0 : 1;
        it(`marker ${marker} × file ${kind} × ${location} → ${decision}, adopted ${adopted}, ${imported} imported`, () => {
          expect(runCell(marker, kind, location)).toEqual({ decision, adopted, imported });
        });
      }
    }
  }
});
