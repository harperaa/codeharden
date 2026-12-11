import type { GithubIssue, VerificationLessonEffect } from "@codeden/contracts";
import { describe, expect, it } from "vitest";
import type { FailureOccurrence } from "../src/harden/verification/learning-failures";
import { retiredLessonProposal } from "../src/harden/verification/learning-proposals";
import { resolvingPr } from "../src/harden/verification/learning-routes";
import { AREA_MAX, folderOf, runAreas } from "../src/harden/verification/learning-rules";
import { T0, vLesson } from "./support/verification-fixtures";

/**
 * Edges of the learning loop found in review: area lengths the record can't keep, a retired
 * lesson's replacement for a cause no check can prevent or outside its area, and a "Fixes #n"
 * that didn't close its issue.
 */

const effect: VerificationLessonEffect = {
  origin: "verification",
  enteredBriefsAt: T0,
  before: { runs: 10, failures: 5, per10: 5 },
  after: { runs: 10, failures: 5, per10: 5 },
  verdict: "no_effect",
};

const failure = (runId: string, area: string | null, cause = "defect"): FailureOccurrence => ({
  runId,
  prNumber: Number(runId.replace(/\D/g, "")) || 1,
  headSha: "a".repeat(40),
  cause: cause as FailureOccurrence["cause"],
  area,
  what: "review",
  path: area ? `${area}/file.ts` : null,
  at: new Date(Date.parse(T0) + 60_000).toISOString(),
});

describe("areas the record keeps", () => {
  it("never records an area longer than the run's schema allows, nor cuts one short", () => {
    const long = `${"a".repeat(151)}/${"b".repeat(151)}`;
    expect(long.length).toBeGreaterThan(AREA_MAX);
    expect(folderOf(`${long}/file.ts`)).toBeNull();
    // The run is still recorded, in no area rather than in a shortened (other) one.
    expect(runAreas(["apps/web/src/a.ts", `${long}/file.ts`])).toBeNull();
    expect(runAreas(["apps/web/src/a.ts", "README.md"])).toEqual(["apps/web/src"]);
  });

  it("proposes no replacement for a lesson whose area a proposal can't carry", () => {
    const lesson = vLesson({ cause: "defect", area: "x".repeat(AREA_MAX + 1) });
    expect(retiredLessonProposal(lesson, effect, [], [], [])).toBeNull();
  });
});

describe("a retired lesson's replacement", () => {
  it("is never a check for a cause no check can prevent", () => {
    const lesson = vLesson({ cause: "provider_unavailable", area: null });
    expect(retiredLessonProposal(lesson, effect, [], [], [])).toBeNull();
  });

  it("names only the failures in the lesson's area, as its effect measured them", () => {
    const lesson = vLesson({ cause: "defect", area: "apps/web" });
    const draft = retiredLessonProposal(
      lesson,
      effect,
      [
        failure("run-1", "apps/web/src"),
        failure("run-2", "apps/server/src"),
        failure("run-3", null),
      ],
      [],
      [],
    );
    expect(draft?.count).toBe(1);
    expect(draft?.text).toContain("apps/web/src/file.ts");
    expect(draft?.text).not.toContain("apps/server");
  });
});

describe("a filed proposal's merge", () => {
  const github = (issue: Partial<GithubIssue> | null, pr: number | null) => ({
    issue: () => (issue ? ({ number: 101, ...issue } as GithubIssue) : null),
    mergedPrClosing: () => (pr === null ? null : ({ number: pr } as never)),
  });

  it("counts only once GitHub closed the issue as completed", () => {
    // A "Fixes #101" merged into another branch: the issue stays open.
    expect(resolvingPr(github({ state: "open", stateReason: null }, 140), "p1", 101)).toBeNull();
    expect(resolvingPr(github(null, 140), "p1", 101)).toBeNull();
    expect(
      resolvingPr(github({ state: "closed", stateReason: "not_planned" }, 140), "p1", 101),
    ).toBeNull();
    expect(
      resolvingPr(github({ state: "closed", stateReason: "completed" }, null), "p1", 101),
    ).toBe(null);
    expect(resolvingPr(github({ state: "closed", stateReason: "completed" }, 140), "p1", 101)).toBe(
      140,
    );
    expect(resolvingPr(github({ state: "closed", stateReason: null }, 140), "p1", 101)).toBe(140);
  });
});
