import {
  chmodSync,
  existsSync,
  linkSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { startNewRecord } from "../src/harden/verification/lesson-import";
import { VERIFICATION_SCHEMA_VERSION } from "../src/harden/verification/projections";
import {
  VERIFICATION_RECORD_FILE,
  VERIFICATION_RECORD_MARKER_FILE,
  VerificationRecordDb,
  VerificationRecordUnavailable,
} from "../src/harden/verification/record-db";
import { moveAside } from "../src/harden/verification/record-file";
import { T0, vHistory, vLesson, vStarted } from "./support/verification-fixtures";

/**
 * Verification phase 1: whose file `<home>/harden-verification.db` is, and what is refused
 * (`docs/codeharden-verification-design.md` §6; the rules in `record-file.ts`).
 */

let home: string;
let db: VerificationRecordDb;

beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), "harden-verification-file-"));
  db = new VerificationRecordDb({ home });
});
afterEach(() => {
  db.close();
  rmSync(home, { recursive: true, force: true });
});

const file = () => join(home, VERIFICATION_RECORD_FILE);
const marker = () => join(home, VERIFICATION_RECORD_MARKER_FILE);
const posix = process.platform !== "win32";
const mode = (path: string) => statSync(path).mode & 0o777;

const tablesOf = (path: string): string[] => {
  const raw = new DatabaseSync(path, { readOnly: true });
  const names = raw
    .prepare("SELECT name FROM sqlite_master WHERE type = 'table' ORDER BY name")
    .all()
    .map((t) => String(t.name));
  raw.close();
  return names;
};

/** A record with one run in it, closed. */
const oneRun = () => {
  db.append({ projectId: "p1", at: T0, kind: "run.started", payload: vStarted() });
  db.close();
};

const expectUnusable = (store: VerificationRecordDb, state: string) => {
  expect(store.status().state).toBe(state);
  expect(() => store.records()).toThrow(VerificationRecordUnavailable);
  expect(() =>
    store.append({
      projectId: "p1",
      at: T0,
      kind: "mode.changed",
      payload: { mode: true, by: "person" },
    }),
  ).toThrow(VerificationRecordUnavailable);
};

describe("opening", () => {
  it("makes the file on first use, mode 0600, with its marker", () => {
    expect(existsSync(file())).toBe(false);
    expect(db.status()).toEqual({ state: "ok", reason: null });
    expect(existsSync(marker())).toBe(true);
    if (posix) expect(mode(file())).toBe(0o600);
  });

  it("refuses a newer schema and leaves the file untouched", () => {
    oneRun();
    const raw = new DatabaseSync(file());
    raw.prepare("UPDATE meta SET value = '99' WHERE key = 'schema'").run();
    raw.close();
    if (posix) chmodSync(file(), 0o644);
    const before = readFileSync(file());

    const fresh = new VerificationRecordDb({ home });
    expectUnusable(fresh, "newer");
    expect(fresh.status().reason).toContain("newer build");
    fresh.close();
    expect(readFileSync(file()).equals(before)).toBe(true);
    if (posix) expect(mode(file())).toBe(0o644);
  });

  it("refuses foreign files and adds nothing to them", () => {
    const cases: [string, string[]][] = [
      ["another program's tables", ["CREATE TABLE other (x TEXT)"]],
      [
        "a meta table without a schema row",
        [
          "CREATE TABLE meta (key TEXT PRIMARY KEY, value TEXT NOT NULL)",
          "CREATE TABLE records (x)",
        ],
      ],
      [
        "a schema row but no records table",
        [
          "CREATE TABLE meta (key TEXT PRIMARY KEY, value TEXT NOT NULL)",
          "INSERT INTO meta (key, value) VALUES ('schema', '1')",
        ],
      ],
      ["an unversioned file with records", ["CREATE TABLE records (x)"]],
    ];
    for (const [, statements] of cases) {
      rmSync(file(), { force: true });
      const raw = new DatabaseSync(file());
      for (const sql of statements) raw.exec(sql);
      raw.close();
      const before = tablesOf(file());
      const fresh = new VerificationRecordDb({ home });
      expectUnusable(fresh, "foreign");
      fresh.close();
      expect(tablesOf(file())).toEqual(before);
    }
    expect(existsSync(marker())).toBe(false);
  });

  it("refuses an unreadable file", () => {
    writeFileSync(file(), "this is not a database, just some text that fills a page ".repeat(20));
    expectUnusable(db, "unreadable");
  });

  it("reports a missing file when the marker says one was made, and starts no empty one", () => {
    oneRun();
    rmSync(file());
    const fresh = new VerificationRecordDb({ home });
    expectUnusable(fresh, "missing");
    expect(existsSync(file())).toBe(false);
  });

  it("refuses an empty database file when the marker exists, and leaves it empty", () => {
    oneRun();
    writeFileSync(file(), "");
    const fresh = new VerificationRecordDb({ home });
    expectUnusable(fresh, "missing");
    fresh.close();
    expect(statSync(file()).size).toBe(0);
  });

  it("makes a record in an empty file when there is no marker", () => {
    writeFileSync(file(), "");
    expect(db.status().state).toBe("ok");
    expect(existsSync(marker())).toBe(true);
  });

  it("reports missing when the file goes while the store has it open", () => {
    db.append({ projectId: "p1", at: T0, kind: "run.started", payload: vStarted() });
    rmSync(file());
    expectUnusable(db, "missing");
  });
});

describe("the marker", () => {
  it("is written before use when a record of ours has none (an interrupted first open)", () => {
    oneRun();
    rmSync(marker());
    const fresh = new VerificationRecordDb({ home });
    expect(fresh.status().state).toBe("ok");
    expect(existsSync(marker())).toBe(true);
    expect(fresh.records()).toHaveLength(1);
    fresh.close();
  });

  it("that can't be written makes the record unavailable, with nothing written", () => {
    oneRun();
    rmSync(marker());
    mkdirSync(marker());
    const fresh = new VerificationRecordDb({ home });
    expectUnusable(fresh, "unreadable");
    fresh.close();
    const raw = new DatabaseSync(file(), { readOnly: true });
    expect(raw.prepare("SELECT COUNT(*) AS n FROM records").get()?.n).toBe(1);
    raw.close();
  });
});

describe("Start a new record", () => {
  const now = new Date("2026-12-06T12:00:00.000Z");
  const aside = () => `${file()}.set-aside-2026-12-06T12-00-00-000Z`;

  it("sets the old file aside and starts empty, mode 0600", () => {
    writeFileSync(file(), "garbage ".repeat(200));
    expect(db.status().state).toBe("unreadable");
    expect(db.startNew(now).movedTo).toBe(aside());
    expect(readFileSync(aside(), "utf8")).toBe("garbage ".repeat(200));
    if (posix) expect(mode(file())).toBe(0o600);
    expect(db.status().state).toBe("ok");
    expect(db.records()).toEqual([]);
    expect(readdirSync(home).sort()).toEqual(
      [
        VERIFICATION_RECORD_FILE,
        VERIFICATION_RECORD_MARKER_FILE,
        `${VERIFICATION_RECORD_FILE}.set-aside-2026-12-06T12-00-00-000Z`,
      ].sort(),
    );
  });

  it("never overwrites an earlier set-aside file with the same name", () => {
    writeFileSync(aside(), "first");
    writeFileSync(file(), "second");
    expect(db.startNew(now).movedTo).toBe(`${aside()}-2`);
    writeFileSync(file(), "third");
    db.close();
    expect(db.startNew(now).movedTo).toBe(`${aside()}-3`);
    expect(readFileSync(aside(), "utf8")).toBe("first");
    expect(readFileSync(`${aside()}-2`, "utf8")).toBe("second");
    expect(readFileSync(`${aside()}-3`, "utf8")).toBe("third");
  });

  it("takes the next name when another file appears at the chosen one before the move", () => {
    writeFileSync(file(), "ours");
    const tried: string[] = [];
    const racingLink = (from: string, to: string) => {
      tried.push(to);
      // Another process creates the first name between the choice and the move.
      if (tried.length === 1) writeFileSync(to, "theirs");
      linkSync(from, to);
    };
    expect(moveAside(file(), now, racingLink)).toBe(`${aside()}-2`);
    expect(tried).toEqual([aside(), `${aside()}-2`]);
    expect(readFileSync(aside(), "utf8")).toBe("theirs");
    expect(readFileSync(`${aside()}-2`, "utf8")).toBe("ours");
    expect(existsSync(file())).toBe(false);
  });

  it("falls back to a rename where the file system has no hard links", () => {
    writeFileSync(file(), "ours");
    const noLinks = () => {
      throw Object.assign(new Error("cross-device link"), { code: "EXDEV" });
    };
    expect(moveAside(file(), now, noLinks)).toBe(aside());
    expect(readFileSync(aside(), "utf8")).toBe("ours");
    expect(existsSync(file())).toBe(false);
  });

  it("works when the file is missing", () => {
    oneRun();
    rmSync(file());
    const fresh = new VerificationRecordDb({ home });
    expect(fresh.status().state).toBe("missing");
    expect(fresh.startNew(now).movedTo).toBeNull();
    expect(fresh.status().state).toBe("ok");
    fresh.close();
  });
});

describe("whose record it is (rule 5)", () => {
  const now = new Date("2026-12-06T12:00:00.000Z");
  const markerJson = () => JSON.parse(readFileSync(marker(), "utf8")) as { recordId?: string };
  const fileId = (path: string) => {
    const raw = new DatabaseSync(path, { readOnly: true });
    const id = raw.prepare("SELECT value FROM meta WHERE key = 'record_id'").get()?.value;
    raw.close();
    return id === undefined ? null : String(id);
  };
  const withLesson = (store: VerificationRecordDb, text: string) => {
    store.append({ projectId: "p1", at: T0, kind: "lesson.recorded", payload: vLesson({ text }) });
    store.close();
  };

  /**
   * A record with the same schema and a lesson in it, made in another home: as this home's file it
   * holds another id, or (`dropId`) none, like a file of an earlier build.
   */
  const foreignRecord = (dropId: boolean) => {
    const other = mkdtempSync(join(tmpdir(), "harden-verification-other-"));
    const theirs = new VerificationRecordDb({ home: other });
    withLesson(theirs, "Foreign lesson");
    const path = join(other, VERIFICATION_RECORD_FILE);
    if (dropId) {
      const raw = new DatabaseSync(path);
      raw.prepare("DELETE FROM meta WHERE key = 'record_id'").run();
      raw.close();
    }
    return { other, bytes: readFileSync(path) };
  };

  it("names the record's id in the marker and the file", () => {
    expect(db.status().state).toBe("ok");
    db.close();
    expect(markerJson().recordId).toBeTruthy();
    expect(fileId(file())).toBe(markerJson().recordId);
  });

  for (const dropId of [false, true]) {
    const label = dropId ? "with no id" : "with another id";
    it(`refuses a schema-compatible foreign file ${label}, and imports nothing from it`, () => {
      withLesson(db, "Our lesson");
      const { other, bytes } = foreignRecord(dropId);
      writeFileSync(file(), bytes);
      const store = new VerificationRecordDb({ home });
      expectUnusable(store, "foreign");
      expect(store.status().reason).toContain("isn't this home's verification record");

      const result = startNewRecord(store, now);
      expect(result.movedTo).toMatch(/set-aside/);
      expect(result.importedLessons).toBe(0);
      expect(result.importProblem).toMatch(/isn't confirmed as this home's/);
      expect(store.lessons("p1")).toEqual([]);
      store.close();
      rmSync(other, { recursive: true, force: true });
    });
  }

  for (const [label, text] of [
    ["from before ids existed", JSON.stringify({ version: 1, createdAt: T0 })],
    ["that can't be read", "not a marker"],
  ] as const) {
    it(`refuses a foreign file with an id beside a marker ${label}, and imports nothing`, () => {
      withLesson(db, "Our lesson");
      const { other, bytes } = foreignRecord(false);
      writeFileSync(file(), bytes);
      writeFileSync(marker(), text);
      const store = new VerificationRecordDb({ home });
      expectUnusable(store, "foreign");
      expect(store.status().reason).toContain("doesn't name");
      // Nothing was adopted: the marker still names no id.
      expect(readFileSync(marker(), "utf8")).toBe(text);

      const result = startNewRecord(store, now);
      expect(result.importedLessons).toBe(0);
      expect(result.importProblem).toMatch(/isn't confirmed as this home's/);
      expect(store.lessons("p1")).toEqual([]);
      store.close();
      rmSync(other, { recursive: true, force: true });
    });
  }

  it("gives a file and marker from before ids existed one id, and still carries its lessons over", () => {
    withLesson(db, "Our lesson");
    const raw = new DatabaseSync(file());
    raw.prepare("DELETE FROM meta WHERE key = 'record_id'").run();
    raw.close();
    writeFileSync(marker(), JSON.stringify({ version: 1, createdAt: T0 }));

    const store = new VerificationRecordDb({ home });
    expect(store.status().state).toBe("ok");
    const id = markerJson().recordId;
    expect(id).toBeTruthy();
    expect(fileId(file())).toBe(id);

    const result = startNewRecord(store, now);
    expect(result).toMatchObject({ importedLessons: 1, importProblem: null });
    expect(store.lessons("p1").map((l) => l.text)).toEqual(["Our lesson"]);
    expect(markerJson().recordId).not.toBe(id);
    store.close();
  });
});

describe("a schema upgrade", () => {
  it("keeps every record and fills the projections from them", () => {
    // A file of an earlier schema: the log and its meta, no projection tables yet.
    const raw = new DatabaseSync(file());
    raw.exec("CREATE TABLE meta (key TEXT PRIMARY KEY, value TEXT NOT NULL)");
    raw.exec(
      "CREATE TABLE records (seq INTEGER PRIMARY KEY AUTOINCREMENT, project_id TEXT NOT NULL, pr_number INTEGER, run_id TEXT, kind TEXT NOT NULL, at TEXT NOT NULL, data TEXT NOT NULL)",
    );
    raw.prepare("INSERT INTO meta (key, value) VALUES ('schema', '0')").run();
    const insert = raw.prepare(
      "INSERT INTO records (project_id, pr_number, run_id, kind, at, data) VALUES (?, ?, ?, ?, ?, ?)",
    );
    const records = vHistory();
    for (const r of records) {
      insert.run(r.projectId, null, null, r.kind, r.at, JSON.stringify(r.payload));
    }
    raw.close();

    expect(db.status().state).toBe("ok");
    expect(db.records().map((r) => r.kind)).toEqual(records.map((r) => r.kind));
    expect(db.runs()).toHaveLength(3);
    const live = db.projectionRows();
    db.rebuild();
    expect(db.projectionRows()).toEqual(live);
    db.close();
    const check = new DatabaseSync(file(), { readOnly: true });
    expect(check.prepare("SELECT value FROM meta WHERE key = 'schema'").get()?.value).toBe(
      String(VERIFICATION_SCHEMA_VERSION),
    );
    check.close();
  });

  it("reads a phase 1 file (schema 1) and gives its rows the new fields' defaults", () => {
    const records = vHistory();
    for (const r of records) db.append(r);
    db.close();
    const raw = new DatabaseSync(file());
    raw.exec("DROP TABLE findings");
    raw.prepare("UPDATE meta SET value = '1' WHERE key = 'schema'").run();
    raw.close();

    const again = new VerificationRecordDb({ home });
    expect(again.status().state).toBe("ok");
    expect(again.records()).toHaveLength(records.length);
    expect(again.runs().every((r) => r.origin === "verification")).toBe(true);
    expect(again.findings({})).toEqual([]);
    again.close();
  });
});
