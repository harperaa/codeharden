import { describe, expect, it } from "vitest";
import {
  emptyVerificationOutside,
  emptyVerificationWaiting,
  VerificationEscape,
  VerificationEscapeDecision,
  VerificationLesson,
  VerificationMergeOrderEntry,
  VerificationProcessEvent,
  VerificationProjectView,
  VerificationRecord,
  VerificationRunStarted,
} from "../src/index";

/** Verification phase 3b's contracts: factory runs, process records, escape states, page views. */

const roundTrip = <T>(schema: { parse: (v: unknown) => T }, value: unknown): T =>
  schema.parse(JSON.parse(JSON.stringify(schema.parse(value))));

const at = "2026-12-01T10:00:00.000Z";
const sha = "a".repeat(40);

const processEvent = {
  id: "fp-7-approval_wait",
  projectId: "p1",
  cause: "approval_wait",
  sessionId: "s1",
  prNumber: 4,
  factoryItemId: "i1",
  commandClass: "compound",
  action: "command",
  reason: null,
  waitedMs: 180_000,
  startedAt: at,
  endedAt: at,
  sourceSeq: 7,
} as const;

const candidate = {
  id: "e1",
  projectId: "p1",
  origin: "verification",
  prNumber: 3,
  mergeSha: sha,
  source: "fix_forward",
  ref: 9,
  state: "candidate",
  shouldHaveCaught: "unknown",
  cause: "other",
  note: "#9 says it fixes #3",
  dismissedReason: null,
  at,
} as const;

describe("phase 3b records", () => {
  it("round-trips a process record, and refuses an unknown cause or a negative wait", () => {
    expect(roundTrip(VerificationProcessEvent, processEvent)).toEqual(processEvent);
    expect(VerificationProcessEvent.safeParse({ ...processEvent, cause: "lunch" }).success).toBe(
      false,
    );
    expect(VerificationProcessEvent.safeParse({ ...processEvent, waitedMs: -1 }).success).toBe(
      false,
    );
    const rec = { seq: 1, at, projectId: "p1", kind: "process.recorded", payload: processEvent };
    expect(roundTrip(VerificationRecord, rec)).toEqual(rec);
  });

  it("keeps candidate and dismissed escapes to fix-forward, a dismissal with its reason", () => {
    expect(roundTrip(VerificationEscape, candidate)).toEqual(candidate);
    const dismissed = { ...candidate, state: "dismissed", dismissedReason: "A follow-up" };
    expect(roundTrip(VerificationEscape, dismissed)).toEqual(dismissed);
    expect(VerificationEscape.safeParse({ ...candidate, state: "dismissed" }).success).toBe(false);
    expect(VerificationEscape.safeParse({ ...candidate, source: "revert" }).success).toBe(false);
    expect(
      VerificationEscape.safeParse({ ...candidate, state: "confirmed", dismissedReason: "x" })
        .success,
    ).toBe(false);
    // A row stored before phase 3b reads as confirmed.
    const { state: _s, dismissedReason: _d, ...old } = { ...candidate, source: "revert" as const };
    expect(VerificationEscape.parse(old)).toMatchObject({
      state: "confirmed",
      dismissedReason: null,
    });
    const rec = { seq: 2, at, projectId: "p1", kind: "escape.changed", payload: dismissed };
    expect(roundTrip(VerificationRecord, rec)).toEqual(rec);
  });

  it("takes a factory lesson without a cause or run, never a verification lesson", () => {
    const lesson = {
      id: "factory-lesson-l1",
      projectId: "p1",
      origin: "factory",
      text: "Run lint first.",
      key: "run lint first",
      cause: null,
      area: null,
      runId: null,
      prNumber: null,
      reviewerProvider: "codex",
      times: 2,
      state: "forgotten_in_factory",
      createdAt: at,
      lastSeenAt: at,
      changedAt: null,
      replacedBy: null,
      importedFrom: null,
    };
    expect(roundTrip(VerificationLesson, lesson)).toEqual(lesson);
    expect(VerificationLesson.safeParse({ ...lesson, origin: "verification" }).success).toBe(false);
  });

  it("round-trips a factory run with its item, stage and log position", () => {
    const run = {
      id: "fr-3-i1",
      projectId: "p1",
      origin: "factory",
      prNumber: 4,
      headSha: sha,
      changeKey: null,
      diffKey: null,
      trigger: "factory",
      cause: null,
      requestedBy: { kind: "factory" },
      factoryItemId: "i1",
      factoryStage: "verifying",
      sourceSeq: 3,
      pushDocsOnly: null,
      changeClass: null,
      areas: null,
      reviewerUsed: null,
      outside: false,
      outsideUnread: [],
      prSession: { sessionId: "s1", startedBy: "factory" },
      full: true,
      previousRunId: null,
      state: "running",
      startedAt: at,
      finishedAt: null,
    };
    expect(roundTrip(VerificationRunStarted, run)).toEqual(run);
  });
});

describe("phase 3b page views", () => {
  it("gives a phase 3a project view the new headings' defaults", () => {
    // Only the 3b fields are looked at: a view without them takes their defaults.
    const shape = VerificationProjectView.shape;
    const view = {
      escapeCandidates: shape.escapeCandidates.parse(undefined),
      process: shape.process.parse(undefined),
      waiting: shape.waiting.parse(undefined),
      classes: shape.classes.parse(undefined),
      origins: shape.origins.parse(undefined),
      outside: shape.outside.parse(undefined),
      factoryWithoutHead: shape.factoryWithoutHead.parse(undefined),
    };
    expect(view).toEqual({
      escapeCandidates: [],
      process: [],
      waiting: emptyVerificationWaiting(),
      classes: [],
      origins: [],
      outside: emptyVerificationOutside(),
      factoryWithoutHead: 0,
    });
  });

  it("round-trips the merge order (phase 4b), empty for a view without one", () => {
    const field = VerificationProjectView.shape.mergeOrder;
    expect(field.parse(undefined)).toEqual([]);
    const order = [
      { prNumber: 4, headSha: sha, after: [], advice: null, filesUnknown: false },
      {
        prNumber: 6,
        headSha: sha,
        after: [{ prNumber: 4, files: ["pnpm-lock.yaml"], clashGroup: "dependencies" }],
        advice: "merge #4 first; #6 will then need bringing up to date",
        filesUnknown: false,
      },
    ];
    expect(roundTrip(VerificationMergeOrderEntry.array(), order)).toEqual(order);
    expect(
      VerificationMergeOrderEntry.safeParse({
        ...order[1],
        after: [{ prNumber: 4, files: [], clashGroup: "docs" }],
      }).success,
    ).toBe(false);
  });

  it("reads the in-verification count, 0 for a view without one, never negative", () => {
    const field = VerificationProjectView.shape.inVerification;
    expect(field.parse(undefined)).toBe(0);
    expect(field.parse(3)).toBe(3);
    expect(field.safeParse(-1).success).toBe(false);
    expect(field.safeParse(1.5).success).toBe(false);
  });

  it("takes a decision with a reason, and nothing else", () => {
    const d = { decision: "confirm", reason: " It broke the header ", shouldHaveCaught: "review" };
    expect(VerificationEscapeDecision.parse(d)).toEqual({ ...d, reason: "It broke the header" });
    expect(VerificationEscapeDecision.parse({ decision: "dismiss", reason: "Follow-up" })).toEqual({
      decision: "dismiss",
      reason: "Follow-up",
      shouldHaveCaught: "unknown",
    });
    expect(VerificationEscapeDecision.safeParse({ decision: "dismiss", reason: " " }).success).toBe(
      false,
    );
    expect(
      VerificationEscapeDecision.safeParse({ decision: "dismiss", reason: "x", extra: 1 }).success,
    ).toBe(false);
  });
});
