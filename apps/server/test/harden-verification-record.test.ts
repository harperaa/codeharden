import {
  chmodSync,
  existsSync,
  mkdtempSync,
  readdirSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import type { VerificationRecordInput } from "@codeden/contracts";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { ProjectionConflict } from "../src/harden/verification/projections";
import {
  VERIFICATION_RECORD_FILE,
  VERIFICATION_RECORD_MARKER_FILE,
  VerificationRecordDb,
  VerificationRecordUnavailable,
} from "../src/harden/verification/record-db";
import {
  at,
  T0,
  vCheck,
  vEscape,
  vFix,
  vLesson,
  vOverride,
  vRun,
} from "./support/verification-fixtures";

/**
 * Verification phase 1: the record file `<home>/harden-verification.db`
 * (`docs/codeharden-verification-design.md` §6). A real SQLite file in a temp folder.
 */

let home: string;
let db: VerificationRecordDb;

beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), "harden-verification-"));
  db = new VerificationRecordDb({ home });
});
afterEach(() => {
  db.close();
  rmSync(home, { recursive: true, force: true });
});

const file = () => join(home, VERIFICATION_RECORD_FILE);
const marker = () => join(home, VERIFICATION_RECORD_MARKER_FILE);

/** A mixed history: two pull requests, a fix round, a superseded head, a lesson and its change. */
const history = (): VerificationRecordInput[] => {
  const base = { projectId: "p1" } as const;
  const run1 = vRun();
  const run2 = vRun({
    id: "run-2",
    headSha: "b".repeat(40),
    startedAt: at(20),
    previousRunId: "run-1",
  });
  const run3 = vRun({ id: "run-3", prNumber: 2, projectId: "p1", startedAt: at(1) });
  return [
    { ...base, at: T0, kind: "mode.changed", payload: { mode: true, by: "person" } },
    { ...base, at: T0, kind: "run.started", payload: run1 },
    { ...base, at: at(1), kind: "run.started", payload: run3 },
    {
      ...base,
      at: at(5),
      kind: "check.finished",
      payload: vCheck({ state: "fail", cause: "test_failure", inputKey: "k-ci" }),
    },
    {
      ...base,
      at: at(8),
      kind: "check.finished",
      payload: vCheck({
        id: "check-r1",
        check: "review",
        stage: 2,
        inputKey: "k-review",
        costUsd: 0.5,
      }),
    },
    {
      ...base,
      at: at(10),
      kind: "fix.started",
      payload: vFix({ finishedAt: null, outcome: null }),
    },
    { ...base, at: at(15), kind: "lesson.recorded", payload: vLesson() },
    { ...base, at: at(20), kind: "fix.finished", payload: vFix() },
    {
      ...base,
      at: at(20),
      kind: "run.finished",
      payload: { ...run1, state: "superseded", finishedAt: at(20) },
    },
    { ...base, at: at(20), kind: "run.started", payload: run2 },
    {
      ...base,
      at: at(25),
      kind: "check.finished",
      payload: vCheck({ id: "check-2", runId: "run-2", headSha: run2.headSha, inputKey: "k-ci" }),
    },
    {
      ...base,
      at: at(26),
      kind: "check.finished",
      payload: vCheck({
        id: "check-r2",
        runId: "run-2",
        headSha: run2.headSha,
        check: "review",
        stage: 2,
        inputKey: "k-review",
        reused: { fromRunId: "run-1", inputKey: "k-review" },
      }),
    },
    {
      ...base,
      at: at(30),
      kind: "run.finished",
      payload: { ...run2, state: "passed", finishedAt: at(30) },
    },
    {
      ...base,
      at: at(31),
      kind: "flaky.recorded",
      payload: { check: "ci", items: ["a.test.ts"], runId: "run-2" },
    },
    {
      ...base,
      at: at(40),
      kind: "lesson.changed",
      payload: vLesson({ state: "in_briefs", changedAt: at(40) }),
    },
    { ...base, at: at(50), kind: "override.recorded", payload: vOverride({ prNumber: 2 }) },
    { ...base, at: at(60), kind: "escape.recorded", payload: vEscape() },
  ];
};

describe("append and project", () => {
  it("gives each record its seq and writes the projections with it", () => {
    const stored = history().map((r) => db.append(r));
    expect(stored.map((r) => r.seq)).toEqual(stored.map((_, i) => i + 1));
    expect(db.records()).toEqual(stored);

    const runs = db.runs({ projectId: "p1" });
    expect(runs.map((r) => [r.id, r.state])).toEqual([
      ["run-1", "superseded"],
      ["run-3", "running"],
      ["run-2", "passed"],
    ]);
    expect(db.checks({ runId: "run-2" }).map((c) => c.id)).toEqual(["check-2", "check-r2"]);
    expect(db.lessons("p1")).toEqual([vLesson({ state: "in_briefs", changedAt: at(40) })]);
    // The newest executed result wins; a reused one is never an index entry.
    expect(db.reusable("p1", "ci", "k-ci")).toMatchObject({ runId: "run-2", state: "pass" });
    expect(db.reusable("p1", "review", "k-review")).toMatchObject({
      runId: "run-1",
      checkId: "check-r1",
    });
    expect(db.reusable("p1", "review", "nope")).toBeNull();
    expect(db.records({ kinds: ["fix.started", "fix.finished"] }).map((r) => r.seq)).toEqual([
      6, 8,
    ]);
  });

  it("refuses a record that contradicts the projections and keeps neither part", () => {
    db.append({ projectId: "p1", at: T0, kind: "run.started", payload: vRun() });
    const before = db.projectionRows();

    // A second active run for the same pull request (the unique index on active runs).
    expect(() =>
      db.append({
        projectId: "p1",
        at: at(1),
        kind: "run.started",
        payload: vRun({ id: "run-x" }),
      }),
    ).toThrow(ProjectionConflict);
    // A check for a run that doesn't exist.
    expect(() =>
      db.append({
        projectId: "p1",
        at: at(1),
        kind: "check.finished",
        payload: vCheck({ runId: "ghost" }),
      }),
    ).toThrow(ProjectionConflict);
    // A finish for an unknown run, and a change to an unknown lesson.
    expect(() =>
      db.append({
        projectId: "p1",
        at: at(1),
        kind: "run.finished",
        payload: vRun({ id: "ghost", state: "passed", finishedAt: at(1) }),
      }),
    ).toThrow(ProjectionConflict);
    expect(() =>
      db.append({ projectId: "p1", at: at(1), kind: "lesson.changed", payload: vLesson() }),
    ).toThrow(ProjectionConflict);

    expect(db.records()).toHaveLength(1);
    expect(db.projectionRows()).toEqual(before);
    // The file is still usable afterwards.
    expect(db.status().state).toBe("ok");
  });

  it("validates a record before writing it", () => {
    expect(() =>
      db.append({
        projectId: "p1",
        at: T0,
        kind: "run.started",
        payload: { ...vRun(), prNumber: 0 },
      }),
    ).toThrow();
    expect(db.records()).toEqual([]);
  });
});

describe("rebuild", () => {
  it("gives the same projections as the live ones", () => {
    for (const r of history()) db.append(r);
    const live = db.projectionRows();
    expect(live.runs).toHaveLength(3);
    expect(live.checks).toHaveLength(4);
    expect(live.lessons).toHaveLength(1);
    expect(live.reuse_index).toHaveLength(2);

    expect(db.rebuild()).toBe(history().length);
    expect(db.projectionRows()).toEqual(live);
  });

  it("refills projections that were emptied by hand", () => {
    for (const r of history()) db.append(r);
    const live = db.projectionRows();
    db.close();
    const raw = new DatabaseSync(file());
    raw.exec("DELETE FROM runs; DELETE FROM checks; DELETE FROM lessons; DELETE FROM reuse_index;");
    raw.close();
    db.rebuild();
    expect(db.projectionRows()).toEqual(live);
  });
});

describe("the file", () => {
  it("is made on first use, mode 0600, with its marker", () => {
    expect(existsSync(file())).toBe(false);
    expect(db.status()).toEqual({ state: "ok", reason: null });
    expect(existsSync(file())).toBe(true);
    expect(existsSync(marker())).toBe(true);
    if (process.platform !== "win32") expect(statSync(file()).mode & 0o777).toBe(0o600);
  });

  it("refuses a newer schema and leaves the file untouched", () => {
    db.append({ projectId: "p1", at: T0, kind: "run.started", payload: vRun() });
    db.close();
    const raw = new DatabaseSync(file());
    raw.prepare("UPDATE meta SET value = '99' WHERE key = 'schema'").run();
    raw.close();

    const fresh = new VerificationRecordDb({ home });
    const status = fresh.status();
    expect(status.state).toBe("newer");
    expect(status.reason).toContain("newer build");
    expect(() => fresh.records()).toThrow(VerificationRecordUnavailable);
    expect(() =>
      fresh.append({
        projectId: "p1",
        at: T0,
        kind: "mode.changed",
        payload: { mode: false, by: "person" },
      }),
    ).toThrow(VerificationRecordUnavailable);
    fresh.close();
    const check = new DatabaseSync(file());
    expect(check.prepare("SELECT value FROM meta WHERE key = 'schema'").get()?.value).toBe("99");
    expect(check.prepare("SELECT COUNT(*) AS n FROM records").get()?.n).toBe(1);
    check.close();
  });

  it("refuses a foreign file and doesn't add its own tables to it", () => {
    const raw = new DatabaseSync(file());
    raw.exec("CREATE TABLE other (x TEXT)");
    raw.close();
    expect(db.status().state).toBe("foreign");
    expect(() => db.runs()).toThrow(VerificationRecordUnavailable);
    const check = new DatabaseSync(file());
    const tables = check.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all();
    check.close();
    expect(tables.map((t) => t.name)).toEqual(["other"]);
  });

  it("refuses an unreadable file", () => {
    writeFileSync(
      file(),
      "this is not a database, just some text that fills a page or so ".repeat(20),
    );
    expect(db.status().state).toBe("unreadable");
    expect(() =>
      db.append({ projectId: "p1", at: T0, kind: "run.started", payload: vRun() }),
    ).toThrow(VerificationRecordUnavailable);
  });

  it("reports a missing file when the marker says one was made, and doesn't start an empty one", () => {
    db.append({ projectId: "p1", at: T0, kind: "run.started", payload: vRun() });
    db.close();
    rmSync(file());
    const fresh = new VerificationRecordDb({ home });
    expect(fresh.status().state).toBe("missing");
    expect(() => fresh.records()).toThrow(VerificationRecordUnavailable);
    expect(existsSync(file())).toBe(false);
  });

  it("Start a new record sets the old file aside and starts empty", () => {
    writeFileSync(file(), "garbage ".repeat(200));
    expect(db.status().state).toBe("unreadable");
    const now = new Date("2026-12-06T12:00:00.000Z");
    const { movedTo } = db.startNew(now);
    expect(movedTo).toBe(`${file()}.set-aside-2026-12-06T12-00-00-000Z`);
    expect(existsSync(movedTo ?? "")).toBe(true);
    expect(db.status().state).toBe("ok");
    expect(db.records()).toEqual([]);
    expect(readdirSync(home).sort()).toEqual(
      [
        VERIFICATION_RECORD_FILE,
        `${VERIFICATION_RECORD_FILE}.set-aside-2026-12-06T12-00-00-000Z`,
        VERIFICATION_RECORD_MARKER_FILE,
      ].sort(),
    );
  });

  it("Start a new record works when the file is missing", () => {
    db.status();
    db.close();
    rmSync(file());
    const fresh = new VerificationRecordDb({ home });
    expect(fresh.status().state).toBe("missing");
    expect(fresh.startNew(new Date()).movedTo).toBeNull();
    expect(fresh.status().state).toBe("ok");
    fresh.close();
  });

  it("an older schema is upgraded and keeps every record, with projections filled from them", () => {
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
    const records = history();
    for (const r of records)
      insert.run(r.projectId, null, null, r.kind, r.at, JSON.stringify(r.payload));
    raw.close();
    chmodSync(file(), 0o644);

    expect(db.status().state).toBe("ok");
    expect(db.records().map((r) => r.kind)).toEqual(records.map((r) => r.kind));
    expect(db.runs()).toHaveLength(3);
    const live = db.projectionRows();
    db.rebuild();
    expect(db.projectionRows()).toEqual(live);
    const check = new DatabaseSync(file());
    expect(check.prepare("SELECT value FROM meta WHERE key = 'schema'").get()?.value).toBe("1");
    check.close();
  });
});
