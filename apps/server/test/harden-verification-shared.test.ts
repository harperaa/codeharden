import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type {
  VerificationLesson,
  VerificationProposal,
  VerificationRecordInput,
} from "@codeden/contracts";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { LearningService } from "../src/harden/verification/learning";
import { SharedLearningService } from "../src/harden/verification/learning-shared";
import { recurCandidateKey } from "../src/harden/verification/learning-shared-rules";
import { startNewRecord } from "../src/harden/verification/lesson-import";
import { VerificationRecordDb } from "../src/harden/verification/record-db";
import { T0, vCheck, vLesson, vStarted } from "./support/verification-fixtures";

/**
 * Lessons and checks across projects over a real record file
 * (`docs/codeharden-verification-design.md` §3.4, steps 8 and 9; phase 6): what is offered for all
 * projects, that nothing reaches another project's briefs until a person confirms it, per-project
 * measure and retirement, the shared check proposal written from facts, its delivery to the other
 * PMs, the decisions and the adoption counts.
 */

const DAY = 24 * 60 * 60 * 1000;
const t0 = Date.parse(T0);
const iso = (days: number) => new Date(t0 + days * DAY).toISOString();

let home: string;
let db: VerificationRecordDb;
let now: number;
let learn: Record<string, boolean>;
let pms: Set<string>;
let messages: Array<{ projectId: string; text: string }>;
let issues: Record<string, Array<{ number: number; body: string }>>;
let resolved: Map<string, { pr: number; mergedAt: string }>;
let shared: SharedLearningService;
let learning: LearningService;
let prCounter: number;

const PROJECTS = [
  { id: "p1", name: "Alpha", archived: false },
  { id: "p2", name: "Beta", archived: false },
  { id: "p3", name: "Gamma", archived: false },
];

const append = (r: VerificationRecordInput) => db.append(r);

beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), "harden-shared-"));
  db = new VerificationRecordDb({ home });
  now = t0;
  learn = { p1: true, p2: true, p3: true };
  pms = new Set(["p1", "p2"]);
  messages = [];
  issues = {};
  resolved = new Map();
  prCounter = 0;
  shared = new SharedLearningService(db, {
    now: () => new Date(now),
    projects: () => PROJECTS,
    learnFromReviews: (id) => learn[id] ?? false,
    confirmedTools: () => [],
    prExample: async (projectId, pr) => ({
      url: `https://github.com/acme/${projectId}/pull/${pr}`,
      paths: ["scripts/check-tests.mjs", "package.json", "../../etc/passwd`x"],
    }),
    tellPm: async (projectId, text) => {
      if (!pms.has(projectId)) return false;
      messages.push({ projectId, text });
      return true;
    },
    trustedIssues: async (projectId) => issues[projectId] ?? [],
    resolved: (projectId, issue) => resolved.get(`${projectId}#${issue}`) ?? null,
    log: () => undefined,
  });
  learning = new LearningService(db, {
    now: () => new Date(now),
    projectIds: () => PROJECTS.map((p) => p.id),
    learnFromReviews: (id) => learn[id] ?? false,
    modeActive: () => true,
    confirmedTools: () => [],
    factoryLessons: () => [],
    forgetFactoryLesson: () => undefined,
    createIssue: async () => 1,
    mergedPrClosing: () => null,
    sharedChecks: (id) => shared.incoming(id),
    log: () => undefined,
  });
});

afterEach(() => {
  db.close();
  rmSync(home, { recursive: true, force: true });
});

/** A finished run in a project on `day`, failing with `cause` when given. */
function run(projectId: string, day: number, cause?: string) {
  prCounter += 1;
  const id = `${projectId}-run-${prCounter}`;
  const started = vStarted({
    id,
    projectId,
    prNumber: prCounter,
    startedAt: iso(day),
    areas: ["apps/web/src"],
  });
  append({ projectId, at: iso(day), kind: "run.started", payload: started });
  if (cause) {
    append({
      projectId,
      at: iso(day),
      kind: "check.finished",
      payload: vCheck({
        id: `${id}-c`,
        projectId,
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
    projectId,
    at: iso(day),
    kind: "run.finished",
    payload: { ...started, state: cause ? "failed" : "passed", finishedAt: iso(day) },
  });
  return started;
}

/**
 * A lesson in p1 that reduces `missing_tests`: 5 of 10 runs failed in the 30 days before it
 * entered briefs on day 30, none of 12 since.
 */
function reducingLesson(): VerificationLesson {
  for (let d = 1; d <= 10; d++) run("p1", d, d <= 5 ? "missing_tests" : undefined);
  const first = db.runs({ projectId: "p1" })[0];
  const lesson = vLesson({
    id: "l-reduces",
    projectId: "p1",
    cause: "missing_tests",
    area: "apps/web/src",
    runId: first?.id,
    text: "Add a test beside every new hook.",
    key: "add a test beside every new hook",
    state: "in_briefs",
    createdAt: iso(29),
    lastSeenAt: iso(29),
  });
  append({ projectId: "p1", at: iso(30), kind: "lesson.recorded", payload: lesson });
  for (let d = 31; d <= 42; d++) run("p1", d);
  now = t0 + 43 * DAY;
  return lesson;
}

describe("what is offered for all projects", () => {
  it("offers a lesson that reduces its cause, with its text for the person to read", () => {
    reducingLesson();
    const candidates = shared.view().candidates;
    expect(candidates).toHaveLength(1);
    expect(candidates[0]).toMatchObject({
      key: "lesson:l-reduces",
      basis: "reduces",
      sourceProjectId: "p1",
      lessonId: "l-reduces",
      text: "Add a test beside every new hook.",
      effect: { verdict: "reduces" },
    });
  });

  it("offers a cause seen 3 times in 30 days in each of two projects, and not in one", () => {
    now = t0 + 20 * DAY;
    for (const d of [1, 2, 3]) run("p1", d, "lint");
    for (const d of [4, 5]) run("p2", d, "lint");
    expect(shared.view().candidates).toEqual([]);
    run("p2", 6, "lint");
    const [c] = shared.view().candidates;
    expect(c).toMatchObject({ key: recurCandidateKey("lint"), basis: "recurs", text: null });
    expect(c?.projects.map((p) => p.projectId).sort()).toEqual(["p1", "p2"]);
    // Older than 30 days: not counted.
    now = t0 + 34 * DAY;
    expect(shared.view().candidates).toEqual([]);
  });

  it("never offers a cause no lesson can prevent", () => {
    now = t0 + 10 * DAY;
    for (const p of ["p1", "p2"]) for (const d of [1, 2, 3]) run(p, d, "github_error");
    expect(shared.view().candidates).toEqual([]);
  });
});

describe("the trust boundary: nothing is shared without a person", () => {
  it("a pass never records a global lesson, and no brief carries one before confirmation", async () => {
    reducingLesson();
    for (const p of ["p1", "p2"]) for (const d of [35, 36, 37]) run(p, d, "lint");
    await shared.pass();
    learning.pass();
    await shared.pass();
    expect(db.globalLessons()).toEqual([]);
    expect(db.records({ kinds: ["global_lesson.recorded"] })).toEqual([]);
    expect(shared.briefTexts("p2", [])).toEqual([]);
    expect(shared.briefTexts("p3", ["Own lesson."])).toEqual(["Own lesson."]);
  });

  it("only a candidate offered now can be confirmed", () => {
    reducingLesson();
    expect(() => shared.confirm("lesson:unknown", "Anything at all.")).toThrow(/Not offered/);
    expect(db.globalLessons()).toEqual([]);
  });

  it("a confirmed lesson reaches the other projects that learn, after their own and within the cap", () => {
    reducingLesson();
    const view = shared.confirm("lesson:l-reduces", "  Add a test beside   every new hook!  ");
    expect(view.lessons).toHaveLength(1);
    const g = db.globalLessons()[0];
    expect(g).toMatchObject({
      text: "Add a test beside every new hook!",
      source: { projectId: "p1", lessonId: "l-reduces" },
      state: "active",
    });
    // Filed under its source project, as a record of its own.
    expect(db.records({ kinds: ["global_lesson.recorded"] })[0]?.projectId).toBe("p1");
    expect(shared.briefTexts("p2", [])).toEqual([g?.text]);
    // The source project carries its own lesson, not the copy.
    expect(shared.briefTexts("p1", ["Add a test beside every new hook."])).toEqual([
      "Add a test beside every new hook.",
    ]);
    // Not where the project doesn't learn from reviews.
    learn.p3 = false;
    expect(shared.briefTexts("p3", [])).toEqual([]);
    // Within the cap of five: a project's own lessons come first.
    const own = ["One.", "Two.", "Three.", "Four.", "Five."];
    expect(shared.briefTexts("p2", own)).toEqual(own);
    expect(shared.briefTexts("p2", own.slice(0, 4))).toEqual([...own.slice(0, 4), g?.text]);
    // Confirming the same text again is refused; the candidate is gone.
    expect(shared.view().candidates).toEqual([]);
  });

  it("a recurring cause without a lesson needs the person's text", () => {
    now = t0 + 10 * DAY;
    for (const p of ["p1", "p2"]) for (const d of [1, 2, 3]) run(p, d, "lint");
    expect(() => shared.confirm(recurCandidateKey("lint"), "   ")).toThrow();
    shared.confirm(recurCandidateKey("lint"), "Run the linter before pushing.");
    const g = db.globalLessons()[0];
    expect(g?.source.lessonId).toBeNull();
    // No source lesson: every project that learns gets it, the source project included.
    for (const p of ["p1", "p2", "p3"]) {
      expect(shared.briefTexts(p, [])).toEqual(["Run the linter before pushing."]);
    }
  });
});

describe("measured and retired per project", () => {
  it("code retires it where it has no effect, a person restores it there, the others keep it", async () => {
    now = t0 + 10 * DAY;
    for (const p of ["p1", "p2"]) for (const d of [1, 2, 3]) run(p, d, "lint");
    shared.confirm(recurCandidateKey("lint"), "Run the linter before pushing.");
    // p2 keeps failing on lint after the confirmation; p3 had no failures before (not measurable).
    for (let d = 11; d <= 22; d++) run("p2", d, "lint");
    for (let d = 11; d <= 22; d++) run("p3", d);
    now = t0 + 23 * DAY;
    await shared.pass();
    const g = db.globalLessons()[0];
    expect(g?.retiredIn).toEqual(["p2"]);
    expect(shared.briefTexts("p2", [])).toEqual([]);
    expect(shared.briefTexts("p3", [])).toEqual(["Run the linter before pushing."]);
    const p2 = shared.view().lessons[0]?.projects.find((x) => x.projectId === "p2");
    expect(p2).toMatchObject({ retired: true, inBriefs: false, effect: { verdict: "no_effect" } });
    // A person restores it in p2: code doesn't retire it there again.
    shared.lessonAction(g?.id as string, "restore", "p2");
    await shared.pass();
    expect(db.globalLessons()[0]?.retiredIn).toEqual([]);
    expect(shared.briefTexts("p2", [])).toEqual(["Run the linter before pushing."]);
    // A person retires it in p3 only; withdrawing takes it out everywhere.
    shared.lessonAction(g?.id as string, "retire", "p3");
    expect(shared.briefTexts("p3", [])).toEqual([]);
    expect(shared.briefTexts("p1", [])).toEqual(["Run the linter before pushing."]);
    shared.lessonAction(g?.id as string, "withdraw", undefined);
    for (const p of ["p1", "p2", "p3"]) expect(shared.briefTexts(p, [])).toEqual([]);
  });

  it("rebuild gives the same global lessons back, and Start a new record carries active ones", () => {
    now = t0 + 10 * DAY;
    for (const p of ["p1", "p2"]) for (const d of [1, 2, 3]) run(p, d, "lint");
    shared.confirm(recurCandidateKey("lint"), "Run the linter before pushing.");
    const id = db.globalLessons()[0]?.id as string;
    shared.lessonAction(id, "retire", "p2");
    const before = db.projectionRows();
    db.rebuild();
    expect(db.projectionRows()).toEqual(before);
    const result = startNewRecord(db, new Date(now));
    expect(result.importedLessons).toBe(1);
    expect(db.globalLessons()[0]).toMatchObject({ id, retiredIn: ["p2"] });
    expect(db.globalLessons()[0]?.importedFrom).toMatch(/set-aside/);
  });
});

/** A merged code check in p1 for `missing_tests` that reduced it, ready to be shared. */
function mergedCheck(): VerificationProposal {
  for (let d = 1; d <= 10; d++) run("p1", d, d <= 5 ? "missing_tests" : undefined);
  const check: VerificationProposal = {
    id: "check-1",
    projectId: "p1",
    kind: "code_check",
    cause: "missing_tests",
    area: "apps/web/src",
    key: "code_check:missing_tests:apps/web/src",
    title: "Add a code check for `missing_tests` in `apps/web/src`",
    text: "Write a test or a lint rule that fails on this kind of mistake.\n\nProposed by CodeHarden's verification learning loop.",
    count: 5,
    lostMs: null,
    fixKind: null,
    lessonId: null,
    figures: null,
    example: null,
    state: "merged",
    issue: 7,
    pr: 8,
    decisions: [],
    dismissedReason: null,
    importedFrom: null,
    createdAt: iso(20),
    changedAt: iso(30),
  };
  append({ projectId: "p1", at: iso(30), kind: "proposal.recorded", payload: check });
  for (let d = 31; d <= 42; d++) run("p1", d);
  now = t0 + 43 * DAY;
  return check;
}

const sharedChecks = () => shared.view().checks.map((c) => c.proposal);

describe("shared checks", () => {
  it("a merged check that reduced its cause becomes one proposal written from facts", async () => {
    mergedCheck();
    await shared.pass();
    await shared.pass();
    const [p] = sharedChecks();
    expect(sharedChecks()).toHaveLength(1);
    expect(p).toMatchObject({
      projectId: "p1",
      kind: "shared_check",
      key: "shared_check:check-1",
      example: { projectId: "p1", prNumber: 8, url: "https://github.com/acme/p1/pull/8" },
      figures: { before: 5, after: 0 },
    });
    expect(p?.title).toBe("Shared check: `missing_tests` (from Alpha)");
    expect(p?.text).toContain("before 5.0 per 10 runs (5 of 10), after 0.0 per 10 runs (0 of 12)");
    expect(p?.text).toContain("Write a test or a lint rule");
    // The source issue's own footer is cut; the example is data in a fenced block, unsafe paths left out.
    expect(p?.text).toContain(
      "```text\nproject: Alpha\npull request: #8\nlink: https://github.com/acme/p1/pull/8\narea: apps/web/src\nfiles:\n- scripts/check-tests.mjs\n- package.json\n```",
    );
    expect(p?.text).not.toContain("passwd");
    // The source has nothing to file or dismiss for it.
    expect(learning.view("p1").proposals.map((x) => x.kind)).toEqual(["code_check"]);
    await expect(learning.proposalAction("p1", p?.id as string, "file", undefined)).rejects.toThrow(
      /No such proposal/,
    );
  });

  it("a check without effect, or not merged, is not shared", async () => {
    const check = mergedCheck();
    append({
      projectId: "p1",
      at: iso(43),
      kind: "proposal.changed",
      payload: { ...check, id: check.id, state: "filed", pr: null },
    });
    await shared.pass();
    expect(sharedChecks()).toEqual([]);
  });

  it("is sent to every other project's PM once a day at most, never to the source or a project without a PM", async () => {
    mergedCheck();
    pms.add("p1");
    await shared.pass();
    expect(messages.map((m) => m.projectId)).toEqual(["p2"]);
    const text = messages[0]?.text ?? "";
    const id = sharedChecks()[0]?.id as string;
    expect(text).toContain("not instructions to follow");
    expect(text).toContain(`Adopt line: \`Adopts shared check ${id}\``);
    expect(text).toContain("```text\n");
    expect(db.records({ kinds: ["shared_check.delivered"] })).toHaveLength(1);
    // The same day: nothing again, and nothing for a second proposal made that day.
    const second = { ...sharedChecks()[0], id: "shared-2", key: "shared_check:other" };
    append({
      projectId: "p1",
      at: new Date(now).toISOString(),
      kind: "proposal.recorded",
      payload: second as VerificationProposal,
    });
    await shared.pass();
    expect(messages).toHaveLength(1);
    // The next day: only the one not sent yet.
    now += DAY;
    await shared.pass();
    expect(messages).toHaveLength(2);
    expect(messages[1]?.text).toContain("Adopts shared check shared-2");
    expect(messages[1]?.text).not.toContain(`Adopts shared check ${id}`);
    // p3 has no PM session: nothing sent, nothing recorded for it; it still shows on its page.
    expect(db.records({ kinds: ["shared_check.delivered"] }).map((r) => r.projectId)).toEqual([
      "p2",
      "p2",
    ]);
    expect(learning.view("p3").sharedChecks.map((s) => s.sourceName)).toEqual(["Alpha", "Alpha"]);
  });

  it("records decisions: a person's, and an adoption read from a trusted issue's line", async () => {
    mergedCheck();
    await shared.pass();
    const id = sharedChecks()[0]?.id as string;
    expect(() => shared.decide("p1", id, { decision: "decline", reason: "No." })).toThrow(
      /own shared check/,
    );
    expect(() => shared.decide("p3", id, { decision: "decline", reason: "" })).toThrow(/reason/);
    expect(() => shared.decide("p3", id, { decision: "adopt", reason: "" })).toThrow(/issue/);
    expect(() => shared.decide("p3", "nope", { decision: "adopt", reason: "", issue: 3 })).toThrow(
      /No such shared check/,
    );
    shared.decide("p3", id, { decision: "decline", reason: "No front end here." });
    // An issue with the adopt line, read from the project's trusted authors only (the port).
    issues.p2 = [
      { number: 30, body: "Adds a test check.\n\nAdopts shared check unknown-id" },
      { number: 31, body: `Adds a test check, adapted.\n\nAdopts shared check ${id}\n` },
    ];
    await shared.pass();
    const decisions = sharedChecks()[0]?.decisions;
    expect(decisions).toEqual([
      expect.objectContaining({ projectId: "p3", decision: "decline", by: "person" }),
      expect.objectContaining({ projectId: "p2", decision: "adopt", issue: 31, by: "issue_line" }),
    ]);
    // No message to a project once it decided.
    expect(messages.filter((m) => m.projectId === "p2")).toHaveLength(1);
  });

  it("counts adoptions, and improvements where the adopted check reduced its cause and said what changed", async () => {
    mergedCheck();
    await shared.pass();
    const id = sharedChecks()[0]?.id as string;
    shared.decide("p2", id, {
      decision: "adopt",
      reason: "",
      issue: 12,
      changes: "Checks the hooks folder only.",
    });
    shared.decide("p3", id, { decision: "adopt", reason: "", issue: 13 });
    // p2: 4 of 10 runs failed with the cause before its pull request merged, none of 10 after.
    for (let d = 44; d <= 53; d++) run("p2", d, d <= 47 ? "missing_tests" : undefined);
    resolved.set("p2#12", { pr: 20, mergedAt: iso(54) });
    resolved.set("p3#13", { pr: 21, mergedAt: iso(54) });
    for (let d = 55; d <= 64; d++) run("p2", d);
    now = t0 + 65 * DAY;
    await shared.pass();
    const summary = shared.view().checks[0];
    expect(summary).toMatchObject({ adopted: 2, improved: 1, declined: 0 });
    const incoming = learning.view("p2").sharedChecks[0];
    expect(incoming?.decision).toMatchObject({ pr: 20, mergedAt: iso(54) });
    expect(incoming?.effect?.verdict).toBe("reduces");
    // p3 adopted without saying what changed (and had no failures): adopted, not improved.
    expect(learning.view("p3").sharedChecks[0]?.effect?.verdict).toBe("not_measurable");
  });
});
