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
import { readMarker } from "../src/harden/verification/record-file";
import { T0, vLesson } from "./support/verification-fixtures";

/**
 * Whose verification record a file is (`ownership.ts`, `docs/codeharden-verification-design.md`
 * §6), every case: this home's marker × the file's id × where the file is. Each cell checks the
 * decision, whether the file was adopted, and how many of its lessons were carried over, through
 * the real startup open and Start a new record (at the home's path) or the set-aside import.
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
    "no id": ["foreign", "foreign"],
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

describe("whose record a file is: every marker × file × location", () => {
  for (const marker of MARKERS) {
    for (const kind of FILES) {
      for (const location of ["home path", "set-aside"] as const) {
        const decision = EXPECTED[marker][kind][location === "home path" ? 0 : 1];
        const adopted = decision === "legacy";
        const imported = decision === "foreign" ? 0 : 1;
        it(`marker ${marker} × file ${kind} × ${location} → ${decision}, adopted ${adopted}, ${imported} imported`, () => {
          expect(runCell(marker, kind, location)).toEqual({ decision, adopted, imported });
        });
      }
    }
  }
});
