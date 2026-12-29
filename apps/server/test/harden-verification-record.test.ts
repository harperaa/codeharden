import { chmodSync, mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import type { VerificationRecordInput } from "@codeden/contracts";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { ProjectionConflict } from "../src/harden/verification/projections";
import {
  latestPerCheck,
  VERIFICATION_RECORD_FILE,
  VerificationRecordDb,
  VerificationRecordUnavailable,
} from "../src/harden/verification/record-db";
import {
  at,
  T0,
  vCheck,
  vFinished,
  vFix,
  vHistory,
  vLesson,
  vRun,
  vStarted,
} from "./support/verification-fixtures";

/**
 * Verification phase 1: appending to the record `<home>/harden-verification.db`, its
 * projections and their rebuild (`docs/codeharden-verification-design.md` §6). The file's own
 * rules are in `harden-verification-record-file.test.ts`. A real SQLite file in a temp folder.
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

/** Expect `input` to be refused and the record and its projections to be as they were. */
function expectRefused(input: VerificationRecordInput, error: unknown = ProjectionConflict): void {
  const records = db.records();
  const rows = db.projectionRows();
  expect(() => db.append(input)).toThrow(error as never);
  expect(db.records()).toEqual(records);
  expect(db.projectionRows()).toEqual(rows);
  expect(db.status().state).toBe("ok");
}

describe("append and project", () => {
  it("gives each record its seq and writes the projections with it", () => {
    const stored = vHistory().map((r) => db.append(r));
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

  it("refuses a second active run for the same pull request, an unknown run or lesson", () => {
    db.append({ projectId: "p1", at: T0, kind: "run.started", payload: vStarted() });
    expectRefused({
      projectId: "p1",
      at: at(1),
      kind: "run.started",
      payload: vStarted({ id: "run-x" }),
    });
    expectRefused({
      projectId: "p1",
      at: at(1),
      kind: "check.finished",
      payload: vCheck({ runId: "ghost" }),
    });
    expectRefused({
      projectId: "p1",
      at: at(1),
      kind: "run.finished",
      payload: vFinished(vRun({ id: "ghost" }), "passed", at(1)),
    });
    expectRefused({ projectId: "p1", at: at(1), kind: "lesson.changed", payload: vLesson() });
  });

  it("validates a record before writing it", () => {
    db.status();
    expectRefused(
      { projectId: "p1", at: T0, kind: "run.started", payload: { ...vStarted(), prNumber: 0 } },
      Error,
    );
  });
});

describe("records must be consistent", () => {
  beforeEach(() => {
    db.append({ projectId: "p1", at: T0, kind: "run.started", payload: vStarted() });
  });

  it("run.started carries a running run with no end", () => {
    const ended = { ...vRun({ id: "run-x", prNumber: 5 }), state: "passed", finishedAt: at(1) };
    expectRefused(
      { projectId: "p1", at: at(1), kind: "run.started", payload: ended } as never,
      Error,
    );
  });

  it("run.finished ends a running run once, of the same project, pull request and head", () => {
    const run = vRun();
    expectRefused({
      projectId: "p1",
      at: at(1),
      kind: "run.finished",
      payload: vFinished({ ...run, headSha: "f".repeat(40) }, "passed", at(1)),
    });
    expectRefused({
      projectId: "p1",
      at: at(1),
      kind: "run.finished",
      payload: vFinished({ ...run, prNumber: 7 }, "passed", at(1)),
    });
    expectRefused({
      projectId: "p2",
      at: at(1),
      kind: "run.finished",
      payload: vFinished({ ...run, projectId: "p2" }, "passed", at(1)),
    });
    db.append({
      projectId: "p1",
      at: at(1),
      kind: "run.finished",
      payload: vFinished(run, "error", at(1)),
    });
    // An ended run (here `error`) never changes again; a retry is a new run.
    expectRefused({
      projectId: "p1",
      at: at(2),
      kind: "run.finished",
      payload: vFinished(run, "passed", at(2)),
    });
  });

  it("check.finished matches its run's project, pull request and head; a late result is kept", () => {
    expectRefused({
      projectId: "p1",
      at: at(1),
      kind: "check.finished",
      payload: vCheck({ headSha: "f".repeat(40) }),
    });
    expectRefused({
      projectId: "p1",
      at: at(1),
      kind: "check.finished",
      payload: vCheck({ prNumber: 7 }),
    });
    expectRefused({
      projectId: "p2",
      at: at(1),
      kind: "check.finished",
      payload: vCheck({ projectId: "p2" }),
    });
    db.append({
      projectId: "p1",
      at: at(1),
      kind: "run.finished",
      payload: vFinished(vRun(), "superseded", at(1)),
    });
    db.append({ projectId: "p1", at: at(2), kind: "check.finished", payload: vCheck() });
    expect(db.checks({ runId: "run-1" })).toHaveLength(1);
  });

  it("takes a check's current result by recorded order, even when the clock moved back", () => {
    // run-1 is started by this block's `beforeEach`.
    const result = (id: string, state: "pass" | "fail", minutes: number) =>
      db.append({
        projectId: "p1",
        at: at(minutes),
        kind: "check.finished",
        payload: vCheck({ id, state, finishedAt: at(minutes) }),
      });
    result("check-pass", "pass", 10);
    result("check-fail", "fail", 5);
    const current = () => latestPerCheck(db.checks({ runId: "run-1" }));
    expect(current().map((c) => [c.id, c.state])).toEqual([["check-fail", "fail"]]);
    db.rebuild();
    expect(current().map((c) => [c.id, c.state])).toEqual([["check-fail", "fail"]]);
  });

  it("fix rounds belong to an existing run of the same pull request and project", () => {
    expectRefused({
      projectId: "p1",
      at: at(1),
      kind: "fix.started",
      payload: vFix({ runId: "ghost" }),
    });
    expectRefused({
      projectId: "p1",
      at: at(1),
      kind: "fix.finished",
      payload: vFix({ prNumber: 7 }),
    });
    expectRefused({ projectId: "p2", at: at(1), kind: "fix.started", payload: vFix() });
    db.append({ projectId: "p1", at: at(1), kind: "fix.started", payload: vFix() });
  });

  it("lesson.changed stays within the lesson's own project", () => {
    db.append({ projectId: "p1", at: at(1), kind: "lesson.recorded", payload: vLesson() });
    expectRefused({
      projectId: "p2",
      at: at(2),
      kind: "lesson.changed",
      payload: vLesson({ projectId: "p2", state: "retired" }),
    });
  });

  it("the envelope's project is the payload's", () => {
    expectRefused({ projectId: "p2", at: at(1), kind: "check.finished", payload: vCheck() }, Error);
  });
});

describe("rebuild", () => {
  it("gives the same projections as the live ones", () => {
    for (const r of vHistory()) db.append(r);
    const live = db.projectionRows();
    expect(live.runs).toHaveLength(3);
    expect(live.checks).toHaveLength(4);
    expect(live.lessons).toHaveLength(1);
    expect(live.reuse_index).toHaveLength(2);

    expect(db.rebuild()).toBe(vHistory().length);
    expect(db.projectionRows()).toEqual(live);
  });

  it("refills projections that were emptied by hand", () => {
    for (const r of vHistory()) db.append(r);
    const live = db.projectionRows();
    db.close();
    const raw = new DatabaseSync(file());
    raw.exec("DELETE FROM runs; DELETE FROM checks; DELETE FROM lessons; DELETE FROM reuse_index;");
    raw.close();
    db.rebuild();
    expect(db.projectionRows()).toEqual(live);
  });
});

describe("a stored row this build can't decode", () => {
  const setRow = (data: string) => {
    const raw = new DatabaseSync(file());
    raw.prepare("UPDATE records SET data = ? WHERE seq = 2").run(data);
    raw.close();
  };

  it("keeps the store unavailable until recheck() reads every record cleanly", () => {
    for (const r of vHistory()) db.append(r);
    db.close();
    const read = new DatabaseSync(file(), { readOnly: true });
    const good = String(read.prepare("SELECT data FROM records WHERE seq = 2").get()?.data);
    read.close();
    setRow("{ not json");

    expect(() => db.records()).toThrow(VerificationRecordUnavailable);
    expect(db.status().state).toBe("unreadable");
    expect(() =>
      db.append({
        projectId: "p1",
        at: at(70),
        kind: "mode.changed",
        payload: { mode: false, by: "person" },
      }),
    ).toThrow(VerificationRecordUnavailable);
    expect(db.recheck().state).toBe("unreadable");

    setRow(good);
    expect(db.status().state).toBe("unreadable");
    expect(db.recheck()).toEqual({ state: "ok", reason: null });
    db.append({
      projectId: "p1",
      at: at(70),
      kind: "mode.changed",
      payload: { mode: false, by: "person" },
    });
    expect(db.records()).toHaveLength(vHistory().length + 1);
  });

  it("stays unavailable when recheck() can't open the record, until a full read succeeds", () => {
    for (const r of vHistory()) db.append(r);
    db.close();
    const read = new DatabaseSync(file(), { readOnly: true });
    const good = String(read.prepare("SELECT data FROM records WHERE seq = 2").get()?.data);
    read.close();
    setRow("{ not json");
    expect(() => db.records()).toThrow(VerificationRecordUnavailable);

    // Another connection holds the write lock, so recheck()'s open fails once (SQLITE_BUSY).
    const holder = new DatabaseSync(file());
    holder.exec("BEGIN IMMEDIATE");
    try {
      expect(db.recheck().state).toBe("unreadable");
    } finally {
      holder.exec("ROLLBACK");
      holder.close();
    }
    // The lock is gone and the record opens, but no full read has proved it readable.
    expect(db.status().state).toBe("unreadable");
    const input: VerificationRecordInput = {
      projectId: "p1",
      at: at(70),
      kind: "mode.changed",
      payload: { mode: false, by: "person" },
    };
    expect(() => db.append(input)).toThrow(VerificationRecordUnavailable);

    setRow(good);
    expect(db.recheck()).toEqual({ state: "ok", reason: null });
    db.append(input);
    expect(db.records()).toHaveLength(vHistory().length + 1);
  });

  it("is cleared by Start a new record", () => {
    for (const r of vHistory()) db.append(r);
    db.close();
    setRow("{ not json");
    expect(() => db.records()).toThrow(VerificationRecordUnavailable);
    db.startNew(new Date("2026-12-06T12:00:00.000Z"));
    expect(db.status().state).toBe("ok");
    expect(db.records()).toEqual([]);
  });

  // A home the server can't write to makes the set-aside move fail (EACCES); root ignores modes.
  const canMakeReadOnly = process.platform !== "win32" && process.getuid?.() !== 0;
  it.skipIf(!canMakeReadOnly)("stays unavailable when Start a new record fails", () => {
    for (const r of vHistory()) db.append(r);
    db.close();
    setRow("{ not json");
    expect(() => db.records()).toThrow(VerificationRecordUnavailable);

    chmodSync(home, 0o500);
    try {
      expect(() => db.startNew(new Date("2026-12-06T12:00:00.000Z"))).toThrow();
    } finally {
      chmodSync(home, 0o700);
    }
    expect(db.status().state).toBe("unreadable");
    expect(() =>
      db.append({
        projectId: "p1",
        at: at(70),
        kind: "mode.changed",
        payload: { mode: false, by: "person" },
      }),
    ).toThrow(VerificationRecordUnavailable);
    expect(readdirSync(home)).not.toContain(
      `${VERIFICATION_RECORD_FILE}.set-aside-2026-12-06T12-00-00-000Z`,
    );
  });
});
