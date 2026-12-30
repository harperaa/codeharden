import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type {
  VerificationFinding,
  VerificationProposal,
  VerificationRecordInput,
} from "@codeden/contracts";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { LearningService } from "../src/harden/verification/learning";
import { VerificationRecordDb } from "../src/harden/verification/record-db";
import { T0, vCheck, vLesson, vStarted } from "./support/verification-fixtures";

/**
 * The learning loop's guards found in review, over a real record file: lessons are judged only
 * while briefs deliver them, a proposal being filed (or whose issue still waits to be recorded)
 * can't be dismissed, two merges in one pass leave a lesson as the first made it, and a reopened
 * alert is dated by its latest fix.
 */

const DAY = 24 * 60 * 60 * 1000;
const t0 = Date.parse(T0);
const iso = (days: number) => new Date(t0 + days * DAY).toISOString();

let home: string;
let db: VerificationRecordDb;
let now: number;
let learn: boolean;
let issues: number;
let createIssue: () => Promise<number>;
let merged: Map<number, number>;
let service: LearningService;

const append = (r: Omit<VerificationRecordInput, "projectId">) =>
  db.append({ projectId: "p1", ...r } as VerificationRecordInput);

beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), "harden-learning-guards-"));
  db = new VerificationRecordDb({ home });
  now = t0;
  learn = true;
  issues = 0;
  createIssue = async () => 100 + ++issues;
  merged = new Map();
  service = new LearningService(db, {
    now: () => new Date(now),
    projectIds: () => ["p1"],
    learnFromReviews: () => learn,
    modeActive: () => true,
    confirmedTools: () => ["codeql"],
    factoryLessons: () => [],
    forgetFactoryLesson: () => undefined,
    createIssue: () => createIssue(),
    mergedPrClosing: (_p, issue) => merged.get(issue) ?? null,
    log: () => undefined,
  });
});

afterEach(() => {
  db.close();
  rmSync(home, { recursive: true, force: true });
});

function run(id: string, day: number, cause?: string) {
  const started = vStarted({
    id,
    prNumber: 1 + Number(id.replace(/\D/g, "") || 0),
    startedAt: iso(day),
    areas: ["apps/web/src"],
  });
  append({ at: iso(day), kind: "run.started", payload: started });
  if (cause) {
    append({
      at: iso(day),
      kind: "check.finished",
      payload: vCheck({
        id: `${id}-c`,
        runId: id,
        prNumber: started.prNumber,
        headSha: started.headSha,
        state: "fail",
        cause: cause as never,
        finishedAt: iso(day),
      }),
    });
  }
  append({
    at: iso(day),
    kind: "run.finished",
    payload: { ...started, state: cause ? "failed" : "passed", finishedAt: iso(day) },
  });
}

/** A lesson in briefs since day 0 whose cause stayed as common: no effect by day 10. */
function noEffectLesson(lastSeenAt = iso(0)) {
  for (let i = 0; i < 10; i++) run(`run-${i}`, -20 + i, i < 5 ? "defect" : undefined);
  const lesson = vLesson({ cause: "defect", area: "apps/web", runId: "run-0", lastSeenAt });
  append({ at: iso(-25), kind: "lesson.recorded", payload: { ...lesson, createdAt: iso(-25) } });
  append({ at: iso(0), kind: "lesson.changed", payload: { ...lesson, state: "in_briefs" } });
  for (let i = 10; i < 20; i++) run(`run-${i}`, 1 + (i - 10) * 0.5, i < 15 ? "defect" : undefined);
  now = t0 + 10 * DAY;
}

const lessonOf = (id: string) => db.lessons("p1").find((l) => l.id === id);
const proposals = () => service.view("p1").proposals;

describe("lessons are judged only while briefs deliver them", () => {
  it("retires nothing and proposes no replacement while the project doesn't learn", () => {
    noEffectLesson();
    learn = false;
    service.pass();
    expect(lessonOf("lesson-1")?.state).toBe("in_briefs");
    expect(proposals().filter((p) => p.lessonId !== null)).toEqual([]);
    learn = true;
    service.pass();
    expect(lessonOf("lesson-1")?.state).toBe("retired");
  });

  it("never retires a lesson the brief doesn't carry (five newer ones are)", () => {
    noEffectLesson(iso(-30));
    for (let i = 2; i <= 6; i++) {
      append({
        at: iso(0),
        kind: "lesson.recorded",
        payload: vLesson({
          id: `lesson-${i}`,
          cause: "lint",
          state: "in_briefs",
          lastSeenAt: iso(i),
        }),
      });
    }
    service.pass();
    expect(lessonOf("lesson-1")?.state).toBe("in_briefs");
    expect(proposals().filter((p) => p.lessonId === "lesson-1")).toEqual([]);
  });
});

describe("dismissing a proposal", () => {
  async function openProposal() {
    for (const id of ["run-1", "run-2", "run-3"]) run(id, 1, "missing_tests");
    now = t0 + 2 * DAY;
    service.pass();
    const [p] = proposals();
    return p?.id ?? "";
  }

  it("is refused while File is in flight, and the file then records the issue", async () => {
    const id = await openProposal();
    let open: (n: number) => void = () => undefined;
    createIssue = () => new Promise<number>((resolve) => (open = resolve));
    const filing = service.proposalAction("p1", id, "file", undefined);
    await expect(service.proposalAction("p1", id, "dismiss", "not now")).rejects.toThrow(
      /being filed/,
    );
    open(101);
    await filing;
    expect(proposals()[0]).toMatchObject({ state: "filed", issue: 101, dismissedReason: null });
  });

  it("is refused while an opened issue waits to be recorded; File records that issue", async () => {
    const id = await openProposal();
    const write = vi.spyOn(db, "append").mockImplementationOnce(() => {
      throw new Error("disk full");
    });
    await expect(service.proposalAction("p1", id, "file", undefined)).rejects.toThrow(/disk full/);
    write.mockRestore();
    await expect(service.proposalAction("p1", id, "dismiss", "not now")).rejects.toThrow(
      /#101 was opened/,
    );
    await service.proposalAction("p1", id, "file", undefined);
    expect(issues).toBe(1);
    expect(proposals()[0]).toMatchObject({ state: "filed", issue: 101 });
  });

  it("is open again when File failed before any issue existed", async () => {
    const id = await openProposal();
    createIssue = async () => {
      throw new Error("GitHub is down");
    };
    await expect(service.proposalAction("p1", id, "file", undefined)).rejects.toThrow(/down/);
    await service.proposalAction("p1", id, "dismiss", "not now");
    expect(proposals()[0]).toMatchObject({ state: "dismissed", dismissedReason: "not now" });
  });
});

describe("merges", () => {
  it("two proposals merged in one pass leave their lesson as the first made it", () => {
    const lesson = vLesson({ cause: "defect", area: "apps/web", state: "restored" });
    append({ at: iso(0), kind: "lesson.recorded", payload: lesson });
    const filed = (id: string, kind: VerificationProposal["kind"], issue: number) =>
      ({
        id,
        projectId: "p1",
        kind,
        cause: "defect",
        area: "apps/web",
        key: `${kind}:${id}`,
        title: "t",
        text: "x",
        count: 1,
        lostMs: null,
        fixKind: null,
        lessonId: lesson.id,
        figures: null,
        example: null,
        state: "filed",
        issue,
        pr: null,
        decisions: [],
        dismissedReason: null,
        importedFrom: null,
        createdAt: iso(0),
        changedAt: iso(0),
      }) as VerificationProposal;
    append({ at: iso(0), kind: "proposal.recorded", payload: filed("a", "agents_md_line", 201) });
    append({ at: iso(0), kind: "proposal.recorded", payload: filed("c", "code_check", 202) });
    merged.set(201, 301);
    merged.set(202, 302);
    now = t0 + DAY;
    service.pass();
    expect(lessonOf(lesson.id)).toMatchObject({
      state: "in_repository",
      replacedBy: { issue: 201, pr: 301 },
    });
    expect(proposals().map((p) => p.state)).toEqual(["merged", "merged"]);
    const changes = db.records().filter((r) => r.kind === "lesson.changed");
    expect(changes).toHaveLength(1);
  });
});

describe("outside corrections", () => {
  it("date a reopened alert by its latest fix, not its first", () => {
    run("run-1", 1);
    const finding: VerificationFinding = {
      id: "f1",
      projectId: "p1",
      origin: "verification",
      prNumber: 2,
      runId: "run-1",
      headSha: "a".repeat(40),
      source: "outside_review",
      tool: "CodeQL",
      ruleId: "js/xss",
      severity: "high",
      cause: "security_concern",
      path: "apps/web/src/page.tsx",
      lines: null,
      text: "x",
      url: "https://example.test/alert",
      state: "open",
      touchedBy: null,
      confirmedBy: null,
      dismissedReason: null,
      reportedAt: null,
      at: iso(1),
    };
    const fixed = { ...finding, state: "addressed" as const, confirmedBy: "alert_fixed" as const };
    append({ at: iso(1), kind: "finding.recorded", payload: finding });
    append({ at: iso(2), kind: "finding.changed", payload: fixed });
    append({ at: iso(3), kind: "finding.changed", payload: finding });
    append({ at: iso(40), kind: "finding.changed", payload: fixed });
    // A change that leaves it addressed keeps the date.
    append({ at: iso(80), kind: "finding.changed", payload: { ...fixed, text: "y" } });
    now = t0 + 45 * DAY;
    expect(service.view("p1").corrections).toEqual([
      { cause: "security_concern", count: 1, by: { outside_addressed: 1 } },
    ]);
    now = t0 + 75 * DAY;
    expect(service.view("p1").corrections).toEqual([]);
  });
});
