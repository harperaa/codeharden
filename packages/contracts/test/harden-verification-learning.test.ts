import { describe, expect, it } from "vitest";
import {
  VerificationLearningView,
  VerificationLesson,
  VerificationLessonAction,
  VerificationProposal,
  VerificationProposalActionBody,
  VerificationRecord,
  VerificationStartNewResult,
} from "../src/index";

/** Verification phase 5 contracts: the learning loop (`docs/codeharden-verification-design.md` §3.4). */

const roundTrip = <T>(schema: { parse: (v: unknown) => T }, value: unknown): T =>
  schema.parse(JSON.parse(JSON.stringify(schema.parse(value))));

const at = "2026-12-01T10:00:00.000Z";

const proposal: VerificationProposal = {
  id: "prop-1",
  projectId: "p1",
  kind: "code_check",
  cause: "missing_tests",
  area: "apps/web/src",
  key: "code_check:missing_tests:apps/web/src",
  title: "Add a check: missing_tests in apps/web/src",
  text: "Written by code from the record.",
  count: 3,
  lostMs: null,
  fixKind: null,
  lessonId: null,
  figures: null,
  example: null,
  state: "open",
  issue: null,
  pr: null,
  decisions: [],
  dismissedReason: null,
  importedFrom: null,
  createdAt: at,
  changedAt: at,
};

const lesson: VerificationLesson = {
  id: "lesson-1",
  projectId: "p1",
  origin: "verification",
  cause: "lint",
  area: null,
  text: "Run lint before pushing.",
  key: "run lint before pushing",
  runId: "run-1",
  prNumber: 12,
  reviewerProvider: null,
  state: "in_briefs",
  replacedBy: null,
  importedFrom: null,
  times: 1,
  createdAt: at,
  lastSeenAt: at,
  changedAt: null,
};

describe("verification proposals", () => {
  it("round-trips each state with what it names", () => {
    expect(roundTrip(VerificationProposal, proposal)).toEqual(proposal);
    const filed = { ...proposal, state: "filed", issue: 7 };
    expect(roundTrip(VerificationProposal, filed)).toEqual(filed);
    const merged = { ...filed, state: "merged", pr: 9 };
    expect(roundTrip(VerificationProposal, merged)).toEqual(merged);
    const dismissed = { ...proposal, state: "dismissed", dismissedReason: "Covered already." };
    expect(roundTrip(VerificationProposal, dismissed)).toEqual(dismissed);
    const process = {
      ...proposal,
      kind: "process_fix",
      cause: "approval_wait",
      fixKind: "allowed_command",
      lostMs: 600_000,
    };
    expect(roundTrip(VerificationProposal, process)).toEqual(process);
  });

  it("refuses a filed proposal without an issue, a pull request before a merge and a bare dismissal", () => {
    expect(() => VerificationProposal.parse({ ...proposal, state: "filed" })).toThrow(/issue/);
    expect(() =>
      VerificationProposal.parse({ ...proposal, state: "filed", issue: 7, pr: 9 }),
    ).toThrow(/pull request/);
    expect(() => VerificationProposal.parse({ ...proposal, state: "merged", issue: 7 })).toThrow(
      /pull request/,
    );
    expect(() => VerificationProposal.parse({ ...proposal, state: "dismissed" })).toThrow(/reason/);
    expect(() => VerificationProposal.parse({ ...proposal, dismissedReason: "x" })).toThrow(
      /reason/,
    );
    expect(() => VerificationProposal.parse({ ...proposal, cause: "not_a_cause" })).toThrow();
    expect(() => VerificationProposal.parse({ ...proposal, text: "x".repeat(5001) })).toThrow();
  });

  it("is a record kind of its own, recorded and changed", () => {
    for (const kind of ["proposal.recorded", "proposal.changed"] as const) {
      const record = { seq: 3, at, projectId: "p1", kind, payload: proposal };
      expect(roundTrip(VerificationRecord, record)).toEqual(record);
    }
  });
});

describe("lessons of the learning loop", () => {
  it("knows the states a lesson reaches by the loop, and a factory lesson's copy", () => {
    for (const state of ["in_repository", "replaced_by_check", "restored"] as const) {
      expect(roundTrip(VerificationLesson, { ...lesson, state }).state).toBe(state);
    }
    const copy = {
      ...lesson,
      id: "factory-f1",
      origin: "factory",
      cause: null,
      runId: null,
      prNumber: null,
      state: "forgotten_in_factory",
    };
    expect(roundTrip(VerificationLesson, copy)).toEqual(copy);
    // A verification lesson always names its cause and run.
    expect(() => VerificationLesson.parse({ ...lesson, cause: null })).toThrow();
  });

  it("round-trips the page's view and the actions' bodies", () => {
    const view = {
      projectId: "p1",
      learnFromReviews: true,
      mode: false,
      lessons: [
        {
          lesson,
          inBriefs: true,
          briefsFrom: null,
          effect: {
            origin: "verification",
            enteredBriefsAt: at,
            before: { runs: 10, failures: 5, per10: 5 },
            after: { runs: 0, failures: 0, per10: null },
            verdict: "too_early",
          },
        },
      ],
      factoryLessons: [
        {
          id: "f1",
          text: "Keep migrations in one chain.",
          times: 2,
          createdAt: at,
          lastSeenAt: at,
          inBriefsAt: at,
          noEffect: false,
        },
      ],
      proposals: [proposal],
      corrections: [{ cause: "lint", count: 2, by: { owning_session: 1, outside_addressed: 1 } }],
      sharedChecks: [],
    };
    expect(roundTrip(VerificationLearningView, view)).toEqual(view);
    expect(VerificationLessonAction.options).toEqual(["retire", "restore", "forget"]);
    expect(VerificationProposalActionBody.parse({ reason: " Not ours. " })).toEqual({
      reason: "Not ours.",
    });
    expect(() => VerificationProposalActionBody.parse({ reason: "x", text: "y" })).toThrow();
    expect(() => VerificationProposalActionBody.parse({ reason: "" })).toThrow();
  });

  it("an older Start a new record result reads as no proposals imported", () => {
    const old = {
      movedTo: "harden-verification.2026-12-01.db",
      importedLessons: 2,
      importProblem: null,
    };
    expect(roundTrip(VerificationStartNewResult, old)).toEqual({ ...old, importedProposals: 0 });
  });
});
