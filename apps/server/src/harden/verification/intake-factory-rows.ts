import type {
  FactoryItem,
  FactoryLesson,
  MergeCheck,
  MergeCheckName,
  VerificationActor,
  VerificationCheckResult,
  VerificationLesson,
  VerificationRunFinished,
  VerificationStage,
} from "@codeden/contracts";
import type { IntakeCtx, ItemMemo } from "./intake-state";
import { causeOf } from "./outcome";

/**
 * The rows the factory intake writes from an item's event (`intake-factory.ts`): how its run
 * ends by §3.3's table, a check's row, its escapes, and its lessons. Pure over the event and the
 * intake's state.
 */

const STAGE: Record<MergeCheckName, VerificationStage> = {
  protected_paths: 0,
  size: 0,
  test_results: 0,
  ui_evidence: 0,
  ci: 1,
  security: 1,
  review: 2,
  tests: 2,
};

const MERGED = new Set(["merged", "watching", "reverted"]);

const ms = (iso: string) => Date.parse(iso);

/**
 * The run state §3.3's table gives an item, the first row that applies from the top; null while
 * it is still running. `notPassed`: the checks not passed at a merge (`merged_unverified`).
 */
export function factoryRunEnd(
  item: Pick<FactoryItem, "stage" | "checks" | "stop" | "failureKind">,
  prClosed: boolean,
): { state: VerificationRunFinished["state"]; notPassed: MergeCheckName[] } | null {
  if (MERGED.has(item.stage)) {
    const notPassed = item.checks
      .filter((c) => c.state !== "pass" && c.state !== "skipped")
      .map((c) => c.name);
    return { state: notPassed.length ? "abandoned" : "passed", notPassed };
  }
  if (item.stop || prClosed) return { state: "abandoned", notPassed: [] };
  if (item.stage === "escalated" || (item.stage === "failed" && item.failureKind === "stuck")) {
    return { state: "needs_person", notPassed: [] };
  }
  if (item.stage === "rejected" || item.stage === "failed") {
    return { state: "failed", notPassed: [] };
  }
  return null;
}

/**
 * Who decided a factory check: CI, the factory's reviewer, or code. `security` and `tests` are the
 * reviewer's only when the factory's detail says so ("Reviewer: …"); a failed audit, or a rule on
 * the changed files, is code's.
 */
export function actorOf(
  item: FactoryItem,
  check: Pick<MergeCheck, "name" | "detail">,
): VerificationActor {
  const name = check.name;
  if (name === "ci") return { kind: "ci" };
  const byReviewer =
    name === "review" ||
    ((name === "tests" || name === "security") && (check.detail ?? "").startsWith("Reviewer"));
  if (byReviewer) {
    if (!item.reviewerProvider) return { kind: "code" };
    return {
      kind: "model",
      provider: item.reviewerProvider,
      ...(item.reviewerSessionId ? { sessionId: item.reviewerSessionId } : {}),
      crossProvider: item.reviewerNote === null && item.reviewerProvider !== item.builderProvider,
    };
  }
  return { kind: "code" };
}

/** The failed CI check names in the factory's detail ("CI failed: a, b and 2 more"). */
export function failedCiNames(detail: string | null): string[] {
  const m = /^CI failed: (.*)$/.exec(detail ?? "");
  if (!m?.[1] || m[1] === "see the PR") return [];
  return m[1]
    .replace(/ and \d+ more$/, "")
    .split(", ")
    .map((s) => s.trim())
    .filter(Boolean);
}

/** The cause of a factory check, read as verification reads one. */
export function factoryCause(c: IntakeCtx, item: FactoryItem, check: MergeCheck) {
  return causeOf(check, {
    review: item.review,
    failedCi: failedCiNames(check.detail),
    ciCauseNames: c.ciCauseNames(item.projectId),
  });
}

/** A decided factory check as a row of the item's current run; its time is approximate. */
export function checkRow(
  c: IntakeCtx,
  item: FactoryItem,
  memo: ItemMemo,
  check: MergeCheck,
  startedAt: string,
): VerificationCheckResult {
  return {
    id: `fc-${c.event.seq}-${item.id}-${check.name}`,
    runId: memo.runId as string,
    projectId: item.projectId,
    prNumber: memo.pr as number,
    headSha: memo.runHead as string,
    check: check.name,
    stage: STAGE[check.name],
    state: check.state,
    escalate: check.escalate,
    detail: (check.detail ?? "").slice(0, 500),
    cause: factoryCause(c, item, check),
    startedAt,
    finishedAt: check.at,
    durationMs: Math.max(0, ms(check.at) - ms(startedAt)),
    durationApproximate: true,
    sourceSeq: c.event.seq,
    costUsd: null,
    tokens: null,
    inputKey: "",
    checkVersion: 0,
    reused: null,
    flaky: false,
    flakyItems: [],
    auditSkipped: null,
    actor: actorOf(item, check),
  };
}

/** A reverted item, and a spot-check's "Found a problem", are escapes (§3.3, "Escapes"). */
export function factoryEscapes(c: IntakeCtx, item: FactoryItem, memo: ItemMemo): void {
  if (memo.pr === null || !item.mergeSha) return;
  const found: Array<{ key: string; source: "revert" | "spot_check"; note: string }> = [];
  if (item.stage === "reverted") {
    found.push({ key: "revert", source: "revert", note: "The factory reverted its merge" });
  }
  if (item.spotCheck?.state === "problem") {
    found.push({
      key: `spot:${item.spotCheck.sampledAt}`,
      source: "spot_check",
      note: `Spot-check: ${item.spotCheck.note ?? "a person found a problem"}`,
    });
  }
  for (const e of found) {
    if (memo.escaped.includes(e.key)) continue;
    const written = c.tx.attempt(() =>
      c.tx.append({
        projectId: item.projectId,
        at: c.event.ts,
        kind: "escape.recorded",
        payload: {
          id: `fe-${c.event.seq}-${item.id}-${e.source}`,
          projectId: item.projectId,
          origin: "factory",
          prNumber: memo.pr as number,
          mergeSha: item.mergeSha as string,
          source: e.source,
          ref: null,
          state: "confirmed",
          shouldHaveCaught: "unknown",
          cause: "other",
          note: e.note.slice(0, 500),
          dismissedReason: null,
          at: c.event.ts,
        },
      }),
    );
    if (written) memo.escaped.push(e.key);
  }
}

/** `factory.lesson.updated`: the lesson copied, or its change recorded, with `origin: factory`. */
export function onFactoryLesson(c: IntakeCtx, lesson: FactoryLesson): void {
  const id = `factory-lesson-${lesson.id}`;
  const existing = c.tx.lesson(id);
  const next: VerificationLesson = {
    id,
    projectId: lesson.projectId,
    origin: "factory",
    text: lesson.text,
    key: lesson.key,
    cause: null,
    area: null,
    runId: null,
    prNumber: lesson.prNumber,
    reviewerProvider: lesson.reviewerProvider,
    times: lesson.times,
    state: lesson.removedAt ? "forgotten_in_factory" : "in_briefs",
    createdAt: lesson.createdAt,
    lastSeenAt: lesson.lastSeenAt,
    changedAt: existing ? c.event.ts : null,
    replacedBy: null,
    importedFrom: null,
  };
  if (
    existing &&
    existing.times === next.times &&
    existing.lastSeenAt === next.lastSeenAt &&
    existing.state === next.state &&
    existing.text === next.text
  ) {
    return;
  }
  c.tx.attempt(() =>
    c.tx.append({
      projectId: lesson.projectId,
      at: c.event.ts,
      kind: existing ? "lesson.changed" : "lesson.recorded",
      payload: next,
    }),
  );
}
