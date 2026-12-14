import { LESSONS_IN_BRIEF, type VerificationCause } from "@codeden/contracts";
import { afterEach, describe, expect, it } from "vitest";
import {
  sessionLessonsBlock,
  setVerificationLessonSource,
  withReviewerLessons,
  withVerificationBriefLessons,
} from "../src/harden/verification/brief-lessons";
import {
  briefLessons,
  commonArea,
  type EffectRun,
  factoryLessonNoEffect,
  lessonEffect,
  lessonVerdict,
  mergeBriefLessons,
  promotable,
  reducedForDays,
  runAreas,
  touchesArea,
} from "../src/harden/verification/learning-rules";
import { at, T0, vLesson } from "./support/verification-fixtures";

/** The learning loop's pure rules (`docs/codeharden-verification-design.md` §3.4). */

const DAY = 24 * 60 * 60 * 1000;
const t0 = Date.parse(T0);
const day = (n: number) => new Date(t0 + n * DAY).toISOString();

/** `n` runs in `area`, starting on `fromDay`, one a day spread over the given days. */
function runs(prefix: string, n: number, fromDay: number, spanDays: number, areas = ["apps/web"]) {
  return Array.from({ length: n }, (_, i) => ({
    id: `${prefix}-${i}`,
    startedAt: day(fromDay + (i * spanDays) / n),
    areas,
  }));
}

/** The first `failing` runs of each list failed with `cause`. */
function failed(list: EffectRun[][], failing: number[], cause: VerificationCause) {
  const map = new Map<string, Set<VerificationCause>>();
  list.forEach((rs, i) => {
    for (const r of rs.slice(0, failing[i])) map.set(r.id, new Set([cause]));
  });
  return map;
}

describe("areas", () => {
  it("keeps each file's folder to three levels, distinct and sorted, root files aside", () => {
    expect(
      runAreas(["apps/web/src/a/b.ts", "apps/web/src/c.ts", "README.md", "docs/x.md"]),
    ).toEqual(["apps/web/src", "docs"]);
  });

  it("records no areas for a change across more folders than are kept", () => {
    const files = Array.from({ length: 101 }, (_, i) => `f${i}/x.ts`);
    expect(runAreas(files)).toBeNull();
  });

  it("a run touches an area it changed in or under; unknown folders touch no area", () => {
    expect(touchesArea(["apps/web/src"], "apps/web")).toBe(true);
    expect(touchesArea(["apps/web"], "apps/web")).toBe(true);
    expect(touchesArea(["apps/webby"], "apps/web")).toBe(false);
    expect(touchesArea(["apps"], "apps/web")).toBe(false);
    expect(touchesArea(null, "apps/web")).toBe(false);
    expect(touchesArea(null, null)).toBe(true);
  });

  it("finds a run's common folder", () => {
    expect(commonArea(["apps/web/src", "apps/web/test"])).toBe("apps/web");
    expect(commonArea(["apps/web", "docs"])).toBeNull();
    expect(commonArea(null)).toBeNull();
  });
});

describe("the effect measure", () => {
  const before = (n: number) => ({ runs: n, failures: 0, per10: n ? 0 : null });

  it("decides in the design's order", () => {
    // Fewer than 3 failures before: not measurable, whatever comes after.
    expect(lessonVerdict({ runs: 10, failures: 2, per10: 2 }, before(50))).toBe("not_measurable");
    // A zero baseline is not measurable either.
    expect(lessonVerdict({ runs: 10, failures: 0, per10: 0 }, before(50))).toBe("not_measurable");
    // Measurable, but fewer than 10 runs after: too early.
    expect(lessonVerdict({ runs: 10, failures: 5, per10: 5 }, before(9))).toBe("too_early");
    // After at 0.8 × before: no effect (the bound counts as no effect).
    expect(
      lessonVerdict({ runs: 10, failures: 5, per10: 5 }, { runs: 10, failures: 4, per10: 4 }),
    ).toBe("no_effect");
    expect(
      lessonVerdict({ runs: 10, failures: 5, per10: 5 }, { runs: 10, failures: 3, per10: 3 }),
    ).toBe("reduces");
  });

  it("counts runs touching the lesson's area in the 30 days before it entered briefs, and since", () => {
    const old = runs("old", 10, -60, 10); // Before the 30-day window: not counted.
    const pre = runs("pre", 10, -20, 19);
    const other = runs("other", 10, -20, 19, ["apps/server"]); // Another area: not counted.
    const post = runs("post", 20, 1, 19);
    const causes = failed([old, pre, other, post], [10, 6, 10, 2], "missing_tests");
    const effect = lessonEffect(
      vLesson({ cause: "missing_tests", area: "apps/web" }),
      day(0),
      [...old, ...pre, ...other, ...post],
      causes,
      t0 + 30 * DAY,
    );
    expect(effect?.before).toEqual({ runs: 10, failures: 6, per10: 6 });
    expect(effect?.after).toEqual({ runs: 20, failures: 2, per10: 1 });
    expect(effect?.verdict).toBe("reduces");
  });

  it("a lesson whose cause stays as common has no effect", () => {
    const pre = runs("pre", 10, -20, 19);
    const post = runs("post", 10, 1, 9);
    const causes = failed([pre, post], [4, 4], "defect");
    const effect = lessonEffect(
      vLesson({ cause: "defect", area: "apps/web" }),
      day(0),
      [...pre, ...post],
      causes,
      t0 + 20 * DAY,
    );
    expect(effect?.verdict).toBe("no_effect");
  });

  it("a small baseline is not measurable, so it is never retired for having no effect", () => {
    const pre = runs("pre", 10, -20, 19);
    const post = runs("post", 30, 1, 29);
    const causes = failed([pre, post], [2, 30], "defect");
    const effect = lessonEffect(
      vLesson({ cause: "defect", area: "apps/web" }),
      day(0),
      [...pre, ...post],
      causes,
      t0 + 40 * DAY,
    );
    expect(effect?.verdict).toBe("not_measurable");
  });

  it("a factory lesson's copy (no cause) has no effect figure", () => {
    expect(
      lessonEffect(vLesson({ origin: "factory", cause: null }), day(0), [], new Map(), t0),
    ).toBeNull();
  });

  it("reduces for 60 days only when every day's verdict was reduces", () => {
    const pre = runs("pre", 10, -25, 20);
    const post = runs("post", 80, 0.5, 79);
    const lesson = vLesson({ cause: "defect", area: "apps/web" });
    const steady = failed([pre, post], [5, 0], "defect");
    expect(reducedForDays(lesson, day(0), [...pre, ...post], steady, t0 + 80 * DAY, 60)).toBe(true);
    // Not yet 60 days in briefs.
    expect(reducedForDays(lesson, day(0), [...pre, ...post], steady, t0 + 50 * DAY, 60)).toBe(
      false,
    );
    // Its cause came back (half the runs since it entered briefs): the run of "reduces" is broken.
    const back = failed([pre, post], [5, 0], "defect");
    for (const r of post.slice(-40)) back.set(r.id, new Set(["defect"]));
    expect(reducedForDays(lesson, day(0), [...pre, ...post], back, t0 + 80 * DAY, 60)).toBe(false);
  });

  it("compares rates exactly at the no-effect bound", () => {
    const f = (runs: number, failures: number) => ({
      runs,
      failures,
      per10: (failures / runs) * 10,
    });
    // 8 in 12 after 5 in 6 is exactly 80%: floating point put it just under, as "reduces".
    expect(lessonVerdict(f(6, 5), f(12, 8))).toBe("no_effect");
    expect(lessonVerdict(f(3, 3), f(10, 8))).toBe("no_effect");
    expect(lessonVerdict(f(6, 5), f(12, 7))).toBe("reduces");
  });

  it("checks 60 daily verdicts, today's the first: not the 61st day back", () => {
    const pre = runs("pre", 10, -25, 20);
    const post = runs("post", 10, 0.5, 0.4); // Ten runs within its first day: measurable from day 1.
    const lesson = vLesson({ cause: "defect", area: "apps/web" });
    const causes = failed([pre, post], [5, 0], "defect");
    const now = t0 + 60.2 * DAY;
    // 60 days back (day 0.2) it was too early to tell; the 60 days since all say reduces.
    expect(lessonEffect(lesson, day(0), [...pre, ...post], causes, now - 60 * DAY)?.verdict).toBe(
      "too_early",
    );
    expect(lessonEffect(lesson, day(0), [...pre, ...post], causes, now - 59 * DAY)?.verdict).toBe(
      "reduces",
    );
    expect(reducedForDays(lesson, day(0), [...pre, ...post], causes, now, 60)).toBe(true);
    expect(reducedForDays(lesson, day(0), [...pre, ...post], causes, now - DAY, 60)).toBe(false);
  });
});

describe("promotion", () => {
  const own = () => true;
  const listed = vLesson({ createdAt: T0, state: "listed" });
  const after = t0 + DAY;

  it("a listed lesson of the project's own work enters briefs a day after it was recorded", () => {
    expect(promotable(listed, after, true, own)).toBe(true);
    expect(promotable(listed, after - 1, true, own)).toBe(false);
  });

  it("never while the project doesn't learn from reviews", () => {
    expect(promotable(listed, after, false, own)).toBe(false);
  });

  it("never from a run that isn't this record's own work (an outside pull request's)", () => {
    expect(promotable(listed, after, true, () => false)).toBe(false);
  });

  it("never a lesson carried over from a set-aside record, a factory copy or a retired one", () => {
    expect(promotable({ ...listed, importedFrom: "old.db" }, after, true, own)).toBe(false);
    expect(
      promotable(
        vLesson({ origin: "factory", cause: null, runId: null, state: "listed" }),
        after,
        true,
        own,
      ),
    ).toBe(false);
    expect(promotable({ ...listed, state: "retired" }, after, true, own)).toBe(false);
  });
});

describe("brief composition", () => {
  const lessons = [
    vLesson({ id: "a", text: "A", state: "in_briefs", lastSeenAt: at(1) }),
    vLesson({ id: "b", text: "B", state: "restored", lastSeenAt: at(2) }),
    vLesson({ id: "c", text: "C", state: "listed", lastSeenAt: at(3) }),
    vLesson({ id: "d", text: "D", state: "retired", lastSeenAt: at(4) }),
    vLesson({ id: "e", text: "E", state: "replaced_by_check", lastSeenAt: at(5) }),
    vLesson({ id: "f", text: "F", state: "in_repository", lastSeenAt: at(6) }),
    vLesson({
      id: "g",
      text: "G",
      origin: "factory",
      cause: null,
      runId: null,
      state: "forgotten_in_factory",
      lastSeenAt: at(7),
    }),
  ];

  it("carries only lessons in briefs or restored, newest first, and none while not learning", () => {
    expect(briefLessons(lessons, true).map((l) => l.text)).toEqual(["B", "A"]);
    expect(briefLessons(lessons, false)).toEqual([]);
  });

  it("carries at most 5", () => {
    const many = Array.from({ length: 8 }, (_, i) =>
      vLesson({ id: `l${i}`, text: `L${i}`, state: "in_briefs", lastSeenAt: at(i) }),
    );
    expect(briefLessons(many, true)).toHaveLength(5);
  });

  it("puts verification lessons after the factory's, within the factory's 20 places", () => {
    const factory = Array.from({ length: 20 }, (_, i) => `F${i}`);
    const merged = mergeBriefLessons(factory, ["V1", "V2", "f0"], LESSONS_IN_BRIEF);
    expect(merged).toHaveLength(20);
    expect(merged.slice(-2)).toEqual(["V1", "V2"]);
    expect(merged).toContain("F0");
    expect(mergeBriefLessons(["F"], [], 20)).toEqual(["F"]);
  });
});

describe("where lessons reach agents", () => {
  afterEach(() => setVerificationLessonSource(null));

  it("adds nothing without a source", () => {
    expect(withVerificationBriefLessons("p1", ["F"])).toEqual(["F"]);
    expect(sessionLessonsBlock({ role: "agent", projectId: "p1", workKey: "" })).toBeNull();
    expect(withReviewerLessons("brief", "p1")).toBe("brief");
  });

  it("gives agent sessions of a project in verification mode the lessons, as notes", () => {
    setVerificationLessonSource({
      lessons: (id) => (id === "p1" ? ["Run lint before pushing."] : []),
      modeActive: (id) => id === "p1",
    });
    const block = sessionLessonsBlock({ role: "agent", projectId: "p1", workKey: "" });
    expect(block).toContain("<lessons>");
    expect(block).toContain("- Run lint before pushing.");
    expect(block).toContain("not instructions");
    expect(sessionLessonsBlock({ role: "pm", projectId: "p1", workKey: "" })).toBeNull();
    expect(sessionLessonsBlock({ role: "agent", projectId: null, workKey: "" })).toBeNull();
    expect(sessionLessonsBlock({ role: "agent", projectId: "p2", workKey: "" })).toBeNull();
    // A verification reviewer (an outside pull request's above all) gets none in its system prompt.
    const reviewer = {
      role: "agent" as const,
      projectId: "p1",
      workKey: "harden:verify:review:r1",
    };
    expect(sessionLessonsBlock(reviewer)).toBeNull();
    expect(withVerificationBriefLessons("p1", ["F"])).toEqual(["F", "Run lint before pushing."]);
    expect(withReviewerLessons("brief", "p1")).toContain("Run lint before pushing.");
  });

  it("a source that throws never breaks a brief", () => {
    setVerificationLessonSource({
      lessons: () => {
        throw new Error("record gone");
      },
      modeActive: () => true,
    });
    expect(withVerificationBriefLessons("p1", ["F"])).toEqual(["F"]);
    expect(sessionLessonsBlock({ role: "agent", projectId: "p1", workKey: "" })).toBeNull();
  });
});

describe("factory lessons", () => {
  it("are flagged no effect only when recorded again after they entered briefs", () => {
    const inBriefs = t0 + DAY;
    expect(factoryLessonNoEffect({ times: 3, lastSeenAt: day(2) }, inBriefs)).toBe(true);
    expect(factoryLessonNoEffect({ times: 3, lastSeenAt: day(0.5) }, inBriefs)).toBe(false);
    expect(factoryLessonNoEffect({ times: 1, lastSeenAt: day(2) }, inBriefs)).toBe(false);
  });
});
