import type {
  VerificationCheckResult,
  VerificationEscape,
  VerificationFixRound,
  VerificationLesson,
  VerificationOverride,
  VerificationRun,
} from "@codeden/contracts";

/** Builders for verification rows with every field set; tests override what they are about. */

export const T0 = "2026-12-01T10:00:00.000Z";

/** `T0` plus `minutes`, as an ISO time. */
export const at = (minutes: number): string =>
  new Date(Date.parse(T0) + minutes * 60_000).toISOString();

export function vRun(over: Partial<VerificationRun> = {}): VerificationRun {
  return {
    id: "run-1",
    projectId: "p1",
    prNumber: 1,
    headSha: "a".repeat(40),
    diffKey: "diff-1",
    trigger: "mode",
    requestedBy: { kind: "mode" },
    prSession: { sessionId: "s1", startedBy: "user" },
    full: true,
    previousRunId: null,
    state: "running",
    startedAt: T0,
    finishedAt: null,
    ...over,
  };
}

export function vCheck(over: Partial<VerificationCheckResult> = {}): VerificationCheckResult {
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
    prNumber: 1,
    round: 1,
    failures: [{ check: "ci", cause: "test_failure" }],
    fixer: { kind: "owning_session", sessionId: "s1" },
    startedAt: at(10),
    finishedAt: at(20),
    outcome: "pushed",
    newHead: "b".repeat(40),
    turnedGreen: ["ci"],
    costUsd: null,
    ...over,
  };
}

export function vOverride(over: Partial<VerificationOverride> = {}): VerificationOverride {
  return {
    id: "ov-1",
    projectId: "p1",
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
    prNumber: 1,
    mergeSha: "c".repeat(40),
    source: "revert",
    ref: 9,
    shouldHaveCaught: "unknown",
    cause: "defect",
    note: "",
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
    ...over,
  };
}
