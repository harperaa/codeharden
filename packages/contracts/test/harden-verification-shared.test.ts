import { describe, expect, it } from "vitest";
import {
  VerificationGlobalLesson,
  VerificationGlobalLessonActionBody,
  VerificationGlobalLessonConfirm,
  VerificationLearningView,
  VerificationProposal,
  VerificationRecord,
  VerificationSharedCheckDecisionBody,
  VerificationSharedView,
} from "../src/index";

/** Verification phase 6 contracts: lessons and checks across projects (design §3.4, steps 8–9). */

const roundTrip = <T>(schema: { parse: (v: unknown) => T }, value: unknown): T =>
  schema.parse(JSON.parse(JSON.stringify(schema.parse(value))));

const at = "2026-12-01T10:00:00.000Z";

const global: VerificationGlobalLesson = {
  id: "g1",
  text: "Run the linter before pushing.",
  key: "run the linter before pushing",
  cause: "lint",
  area: null,
  basis: "recurs",
  source: { projectId: "p1", lessonId: null },
  state: "active",
  retiredIn: ["p2"],
  restoredIn: [],
  confirmedAt: at,
  changedAt: at,
  importedFrom: null,
};

const shared: VerificationProposal = {
  id: "s1",
  projectId: "p1",
  kind: "shared_check",
  cause: "lint",
  area: "src",
  key: "shared_check:c1",
  title: "Shared check: `lint` (from Alpha)",
  text: "Written by code.",
  count: 12,
  lostMs: null,
  fixKind: null,
  lessonId: null,
  figures: { before: 4, after: 0 },
  example: { projectId: "p1", prNumber: 8, url: "https://github.com/a/b/pull/8", paths: ["x.ts"] },
  state: "open",
  issue: null,
  pr: null,
  decisions: [
    { projectId: "p2", decision: "adopt", reason: "", issue: 3, by: "issue_line", at },
    { projectId: "p3", decision: "decline", reason: "No front end.", by: "person", at },
  ],
  dismissedReason: null,
  importedFrom: null,
  createdAt: at,
  changedAt: at,
};

describe("phase 6 contracts", () => {
  it("a global lesson and its records round-trip, filed under the source project", () => {
    expect(roundTrip(VerificationGlobalLesson, global)).toEqual(global);
    for (const kind of ["global_lesson.recorded", "global_lesson.changed"] as const) {
      const record = { seq: 1, at, projectId: "p1", kind, payload: global };
      expect(roundTrip(VerificationRecord, record)).toEqual(record);
      expect(VerificationRecord.safeParse({ ...record, projectId: "p2" }).success).toBe(false);
    }
    const delivered = {
      seq: 2,
      at,
      projectId: "p2",
      kind: "shared_check.delivered",
      payload: { projectId: "p2", day: "2026-12-01", proposalIds: ["s1"] },
    };
    expect(roundTrip(VerificationRecord, delivered)).toEqual(delivered);
    expect(
      VerificationRecord.safeParse({
        ...delivered,
        payload: { ...delivered.payload, proposalIds: [] },
      }).success,
    ).toBe(false);
  });

  it("a shared check with its decisions round-trips, and older decisions still parse", () => {
    expect(roundTrip(VerificationProposal, shared)).toEqual(shared);
    const older = {
      ...shared,
      decisions: [{ projectId: "p2", decision: "decline", reason: "x", at }],
    };
    expect(VerificationProposal.parse(older).decisions[0]?.by).toBeUndefined();
  });

  it("the views and bodies round-trip; a learning view without shared checks still parses", () => {
    const view = {
      candidates: [
        {
          key: "recurs:lint",
          basis: "recurs",
          cause: "lint",
          area: null,
          sourceProjectId: "p1",
          lessonId: null,
          text: null,
          projects: [{ projectId: "p1", runs: 3 }],
          effect: null,
        },
      ],
      lessons: [
        {
          lesson: global,
          projects: [
            { projectId: "p2", source: false, inBriefs: false, retired: true, effect: null },
          ],
        },
      ],
      checks: [{ proposal: shared, sourceName: "Alpha", adopted: 1, improved: 0, declined: 1 }],
    };
    expect(roundTrip(VerificationSharedView, view)).toEqual(view);
    const learning = VerificationLearningView.parse({
      projectId: "p1",
      learnFromReviews: true,
      mode: false,
      lessons: [],
      factoryLessons: [],
      proposals: [],
      corrections: [],
    });
    expect(learning.sharedChecks).toEqual([]);
    expect(
      roundTrip(VerificationGlobalLessonConfirm, { candidate: "recurs:lint", text: "x" }),
    ).toEqual({ candidate: "recurs:lint", text: "x" });
    expect(VerificationGlobalLessonConfirm.safeParse({ candidate: "k", text: "  " }).success).toBe(
      false,
    );
    expect(VerificationGlobalLessonActionBody.safeParse({ projectId: "p1", x: 1 }).success).toBe(
      false,
    );
  });

  it("a decision body refuses a decline without a reason and an adoption without an issue", () => {
    const ok = (v: unknown) => VerificationSharedCheckDecisionBody.safeParse(v).success;
    expect(ok({ decision: "decline", reason: "Not for us." })).toBe(true);
    expect(ok({ decision: "decline" })).toBe(false);
    expect(ok({ decision: "decline", reason: "   " })).toBe(false);
    expect(ok({ decision: "adopt", issue: 4, changes: "Narrower." })).toBe(true);
    expect(ok({ decision: "adopt" })).toBe(false);
  });
});
