import type {
  GithubIssue,
  GithubPr,
  VerificationLessonEffect,
  VerificationProposal,
} from "@codeden/contracts";
import { describe, expect, it } from "vitest";
import type { FailureOccurrence } from "../src/harden/verification/learning-failures";
import {
  codeCheckKey,
  codeCheckProposals,
  retiredLessonProposal,
} from "../src/harden/verification/learning-proposals";
import {
  CLOSED_BY_MERGE_MS,
  type ClosureReader,
  resolvingPr,
} from "../src/harden/verification/learning-routes";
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
    expect(retiredLessonProposal(lesson, effect, [], [], [], new Set())).toBeNull();
  });
});

describe("a retired lesson's replacement", () => {
  it("is never a check for a cause no check can prevent", () => {
    const lesson = vLesson({ cause: "provider_unavailable", area: null });
    expect(retiredLessonProposal(lesson, effect, [], [], [], new Set())).toBeNull();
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
      new Set(["run-1", "run-2", "run-3"]),
    );
    expect(draft?.count).toBe(1);
    expect(draft?.text).toContain("apps/web/src/file.ts");
    expect(draft?.text).not.toContain("apps/server");
  });

  it("names only the runs its effect counted after it entered briefs", () => {
    // run-1 started before the lesson entered briefs (its "before" figures) though its check
    // failed after; run-4 is one of the measured runs since.
    const lesson = vLesson({ cause: "defect", area: "apps/web" });
    const draft = retiredLessonProposal(
      lesson,
      effect,
      [failure("run-1", "apps/web/src"), failure("run-4", "apps/web/lib")],
      [],
      [],
      new Set(["run-4"]),
    );
    expect(draft?.count).toBe(1);
    expect(draft?.text).toContain("apps/web/lib/file.ts");
    expect(draft?.text).not.toContain("apps/web/src");
  });
});

describe("code check proposal keys", () => {
  const now = Date.parse(T0) + 2 * 24 * 60 * 60 * 1000;

  it("keeps an unknown area apart from a folder named `*`", () => {
    expect(codeCheckKey("defect", null)).not.toBe(codeCheckKey("defect", "*"));
    // One failure in a folder named `*` and two with no known folder: neither reaches three.
    const failures = [failure("run-1", "*"), failure("run-2", null), failure("run-3", null)];
    expect(codeCheckProposals("p1", failures, [], [], now)).toEqual([]);
    const three = [...failures, failure("run-4", null)];
    expect(codeCheckProposals("p1", three, [], [], now)).toHaveLength(1);
  });

  it("an unknown area's proposal recorded under the earlier key still counts", () => {
    const three = [failure("run-2", null), failure("run-3", null), failure("run-4", null)];
    const earlier = (state: VerificationProposal["state"], createdAt = T0) =>
      ({ key: "code_check:defect:*", state, createdAt }) as VerificationProposal;
    // Open under the earlier key: not proposed again.
    expect(codeCheckProposals("p1", three, [], [earlier("open")], now)).toEqual([]);
    // Dismissed after these failures: only what came after it counts.
    const later = new Date(now - 1000).toISOString();
    expect(codeCheckProposals("p1", three, [], [earlier("dismissed", later)], now)).toEqual([]);
  });
});

describe("a filed proposal's merge", () => {
  const mergedAt = "2026-12-01T10:00:00.000Z";
  const at = (ms: number) => new Date(Date.parse(mergedAt) + ms).toISOString();
  const closedAt = at(5_000);
  const pr = (over: Partial<GithubPr> = {}) =>
    ({ number: 140, state: "merged", mergedAt, linkedIssues: [101], ...over }) as GithubPr;
  const github = (issue: Partial<GithubIssue> | null, prs: GithubPr[] = [pr()]): ClosureReader => ({
    issue: () => (issue ? ({ number: 101, closedAt, ...issue } as GithubIssue) : null),
    closedPrs: () => prs,
  });
  const done = { state: "closed", stateReason: "completed" } as const;

  it("counts only once GitHub closed the issue as completed", () => {
    // A "Fixes #101" merged into another branch: the issue stays open.
    expect(resolvingPr(github({ state: "open", stateReason: null }), "p1", 101)).toBeNull();
    expect(resolvingPr(github(null), "p1", 101)).toBeNull();
    expect(resolvingPr(github({ state: "closed", stateReason: "not_planned" }), "p1", 101)).toBe(
      null,
    );
    // A closed issue whose reason GitHub didn't give (or that was synced before reasons were).
    expect(resolvingPr(github({ state: "closed", stateReason: null }), "p1", 101)).toBeNull();
    expect(resolvingPr(github({ state: "closed" }), "p1", 101)).toBeNull();
    expect(resolvingPr(github(done, []), "p1", 101)).toBeNull();
    expect(resolvingPr(github(done), "p1", 101)).toBe(140);
  });

  it("counts a merged pull request only when the issue closed with its merge", () => {
    // A person closed the issue a day after a pull request that named it was merged.
    expect(resolvingPr(github({ ...done, closedAt: at(86_400_000) }), "p1", 101)).toBeNull();
    // Closed before the merge: something else closed it.
    expect(resolvingPr(github({ ...done, closedAt: at(-1_000) }), "p1", 101)).toBeNull();
    expect(resolvingPr(github({ ...done, closedAt: at(CLOSED_BY_MERGE_MS) }), "p1", 101)).toBe(140);
    expect(
      resolvingPr(github({ ...done, closedAt: at(CLOSED_BY_MERGE_MS + 1) }), "p1", 101),
    ).toBeNull();
    // Only a merged pull request that links the issue, with a merge time.
    expect(resolvingPr(github(done, [pr({ linkedIssues: [7] })]), "p1", 101)).toBeNull();
    expect(resolvingPr(github(done, [pr({ state: "closed" })]), "p1", 101)).toBeNull();
    expect(resolvingPr(github(done, [pr({ mergedAt: null })]), "p1", 101)).toBeNull();
    expect(
      resolvingPr(
        github(done, [pr({ number: 90, mergedAt: at(-86_400_000) }), pr({ number: 141 })]),
        "p1",
        101,
      ),
    ).toBe(141);
  });
});
