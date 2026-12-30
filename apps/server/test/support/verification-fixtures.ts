import type {
  VerificationEscape,
  VerificationFixRound,
  VerificationLesson,
  VerificationOverride,
  VerificationRecordInput,
  VerificationRunFinished,
  VerificationRunStarted,
} from "@codeden/contracts";
import type { PrCheck, PrRun } from "../../src/harden/verification/record-db";

/** Builders for verification rows with every field set; tests override what they are about. */

export const T0 = "2026-12-01T10:00:00.000Z";

/** `T0` plus `minutes`, as an ISO time. */
export const at = (minutes: number): string =>
  new Date(Date.parse(T0) + minutes * 60_000).toISOString();

export function vRun(over: Partial<PrRun> = {}): PrRun {
  return {
    id: "run-1",
    projectId: "p1",
    origin: "verification",
    prNumber: 1,
    headSha: "a".repeat(40),
    changeKey: null,
    diffKey: "diff-1",
    trigger: "mode",
    cause: null,
    requestedBy: { kind: "mode" },
    changeClass: null,
    areas: null,
    reviewerUsed: null,
    outside: false,
    outsideUnread: [],
    prSession: { sessionId: "s1", startedBy: "user" },
    full: true,
    previousRunId: null,
    factoryItemId: null,
    factoryStage: null,
    sourceSeq: null,
    pushDocsOnly: null,
    state: "running",
    startedAt: T0,
    finishedAt: null,
    ...over,
  };
}

/** A run as `run.started` carries it. */
export function vStarted(
  over: Partial<Omit<PrRun, "state" | "finishedAt">> = {},
): VerificationRunStarted & PrRun {
  return { ...vRun(over), state: "running", finishedAt: null };
}

/** `run` as `run.finished` carries it. */
export function vFinished(
  run: PrRun,
  state: VerificationRunFinished["state"],
  finishedAt: string,
): VerificationRunFinished & PrRun {
  return { ...run, state, finishedAt };
}

/** A mixed history: two pull requests, a fix round, a superseded head, a lesson and its change. */
export function vHistory(): VerificationRecordInput[] {
  const base = { projectId: "p1" } as const;
  const run1 = vStarted();
  const run2 = vStarted({
    id: "run-2",
    headSha: "b".repeat(40),
    startedAt: at(20),
    previousRunId: "run-1",
  });
  const run3 = vStarted({ id: "run-3", prNumber: 2, startedAt: at(1) });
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
    { ...base, at: at(20), kind: "run.finished", payload: vFinished(run1, "superseded", at(20)) },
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
    { ...base, at: at(30), kind: "run.finished", payload: vFinished(run2, "passed", at(30)) },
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
}

export function vCheck(over: Partial<PrCheck> = {}): PrCheck {
  return {
    id: "check-1",
    runId: "run-1",
    projectId: "p1",
    prNumber: 1,
    headSha: "a".repeat(40),
    check: "ci",
    stage: 1,
    state: "pass",
    escalate: false,
    detail: "",
    cause: null,
    startedAt: T0,
    finishedAt: at(5),
    durationMs: 5 * 60_000,
    durationApproximate: false,
    sourceSeq: null,
    costUsd: null,
    tokens: null,
    inputKey: "",
    checkVersion: 1,
    reused: null,
    flaky: false,
    flakyItems: [],
    auditSkipped: null,
    actor: { kind: "ci" },
    ...over,
  };
}

export function vFix(over: Partial<VerificationFixRound> = {}): VerificationFixRound {
  return {
    id: "fix-1",
    runId: "run-1",
    origin: "verification",
    prNumber: 1,
    round: 1,
    kind: "fix",
    failures: [{ check: "ci", cause: "test_failure" }],
    findings: [],
    fixer: { kind: "owning_session", sessionId: "s1" },
    startedAt: at(10),
    finishedAt: at(20),
    outcome: "pushed",
    newHead: "b".repeat(40),
    turnedGreen: ["ci"],
    costUsd: null,
    sourceSeq: null,
    update: null,
    ...over,
  };
}

export function vOverride(over: Partial<VerificationOverride> = {}): VerificationOverride {
  return {
    id: "ov-1",
    projectId: "p1",
    origin: "verification",
    prNumber: 1,
    headSha: "a".repeat(40),
    kind: "accept",
    checks: ["review"],
    reason: "Reviewed by hand",
    at: at(30),
    ...over,
  };
}

export function vEscape(over: Partial<VerificationEscape> = {}): VerificationEscape {
  return {
    id: "esc-1",
    projectId: "p1",
    origin: "verification",
    prNumber: 1,
    mergeSha: "c".repeat(40),
    source: "revert",
    ref: 9,
    state: "confirmed",
    shouldHaveCaught: "unknown",
    cause: "defect",
    note: "",
    dismissedReason: null,
    at: at(60),
    ...over,
  };
}

export function vLesson(over: Partial<VerificationLesson> = {}): VerificationLesson {
  return {
    id: "lesson-1",
    projectId: "p1",
    text: "Add a changelog fragment for user-facing changes.",
    key: "add a changelog fragment for user-facing changes",
    cause: "docs_mismatch",
    area: "apps/web",
    runId: "run-1",
    prNumber: 1,
    reviewerProvider: "codex",
    times: 1,
    state: "listed",
    createdAt: at(15),
    lastSeenAt: at(15),
    changedAt: null,
    replacedBy: null,
    importedFrom: null,
    origin: "verification",
    ...over,
  };
}
