import { createHash, randomUUID } from "node:crypto";
import {
  cleanLessons,
  lessonKey,
  VERIFICATION_FLAKY_ITEMS_MAX,
  type VerificationActor,
  type VerificationCause,
  type VerificationCheckName,
  type VerificationCheckResult,
  type VerificationEscape,
  type VerificationFixRound,
  type VerificationOverride,
  type VerificationReuse,
  type VerificationReviewSubmission,
  type VerificationRun,
  type VerificationRunFinished,
  type VerificationStage,
} from "@codeden/contracts";
import type { RunCheck } from "./outcome";
import type { PrRun, VerificationRecordDb } from "./record-db";

/**
 * Appends verification's facts (`docs/codeharden-verification-design.md` §3.3, "Recorded from
 * the first run"): runs, checks, fix rounds, the reviewer's findings and lessons, overrides and
 * escapes. Lessons are recorded `listed`; only the learning loop's promotion rule moves one into
 * briefs (`learning-rules.ts`, `promotable`).
 */

const STAGE: Record<VerificationCheckName, VerificationStage> = {
  protected_paths: 0,
  size: 0,
  test_results: 0,
  ui_evidence: 0,
  ci: 1,
  security: 1,
  local_tests: 1,
  review: 2,
  tests: 2,
};

/** The version of each check's logic as verification runs it; raised when it changes. */
export const CHECK_VERSION = 1;

const short = (text: string | null, max = 500) => (text ?? "").slice(0, max);

/** The run's fields only the factory intake (or a push's compare) sets; null otherwise. */
type FactoryRunField = "factoryItemId" | "factoryStage" | "sourceSeq" | "pushDocsOnly";

/** What a caller gives `startRun`: the run without what the recorder fills in. */
export type RunInit = Omit<
  VerificationRun,
  "state" | "finishedAt" | "startedAt" | "id" | "outsideUnread" | FactoryRunField
> &
  Partial<Pick<VerificationRun, FactoryRunField>>;

export class Recorder {
  constructor(
    private readonly db: VerificationRecordDb,
    private readonly now: () => Date,
  ) {}

  private at(): string {
    return this.now().toISOString();
  }

  /**
   * A pull request's run, or a preflight (`trigger: preflight`, no pull request or head). The
   * factory's fields (phase 3b) default to null: only the factory intake writes them.
   */
  startRun<R extends RunInit>(
    run: R,
  ): R &
    Pick<VerificationRun, FactoryRunField> & {
      id: string;
      state: "running";
      startedAt: string;
      finishedAt: null;
      outsideUnread: VerificationRun["outsideUnread"];
    } {
    const started = {
      factoryItemId: null,
      factoryStage: null,
      sourceSeq: null,
      pushDocsOnly: null,
      ...run,
      outsideUnread: [],
      id: randomUUID(),
      state: "running" as const,
      startedAt: this.at(),
      finishedAt: null,
    };
    this.db.append({
      projectId: run.projectId,
      at: started.startedAt,
      kind: "run.started",
      payload: started,
    });
    return started;
  }

  finishRun<R extends VerificationRun>(
    run: R,
    state: VerificationRunFinished["state"],
    extra: Partial<Pick<VerificationRun, "cause" | "changeKey" | "outsideUnread">> = {},
  ): R & { state: VerificationRunFinished["state"]; finishedAt: string } {
    const finished = { ...run, ...extra, state, finishedAt: this.at() };
    this.db.append({
      projectId: run.projectId,
      at: finished.finishedAt,
      kind: "run.finished",
      payload: finished,
    });
    return finished;
  }

  /** One check's result; a preflight's has no pull request or head, as its run. */
  check<R extends VerificationRun>(
    run: R,
    c: RunCheck,
    extra: {
      cause: VerificationCause | null;
      actor: VerificationActor;
      startedAt: string;
      costUsd?: number | null;
      auditSkipped?: string | null;
      escalate?: boolean;
      /** What the result depends on (§3.2); empty when it is never reused. */
      inputKey?: string;
      /** The earlier run whose result this is (phase 4: a reused review); null when it ran here. */
      reused?: VerificationReuse | null;
      /**
       * What passed only on a retry (phase 4b: CI's re-run of failed jobs, the local tests' retry
       * of their failing files): the result is marked flaky and a `flaky.recorded` row names them.
       * Empty or absent: a plain result.
       */
      flakyItems?: readonly string[];
    },
  ): VerificationCheckResult & Pick<R, "prNumber" | "headSha"> {
    const finishedAt = this.at();
    const flakyItems = [...new Set(extra.flakyItems ?? [])].slice(0, VERIFICATION_FLAKY_ITEMS_MAX);
    const result: VerificationCheckResult & Pick<R, "prNumber" | "headSha"> = {
      id: randomUUID(),
      runId: run.id,
      projectId: run.projectId,
      prNumber: run.prNumber,
      headSha: run.headSha,
      check: c.name,
      stage: STAGE[c.name],
      state: c.state,
      escalate: extra.escalate ?? c.escalate,
      detail: short(c.detail),
      cause: extra.cause,
      startedAt: extra.startedAt,
      finishedAt,
      durationMs: Math.max(0, Date.parse(finishedAt) - Date.parse(extra.startedAt)),
      durationApproximate: false,
      sourceSeq: null,
      costUsd: extra.costUsd ?? null,
      tokens: null,
      inputKey: extra.inputKey ?? "",
      checkVersion: CHECK_VERSION,
      reused: extra.reused ?? null,
      flaky: flakyItems.length > 0,
      flakyItems,
      auditSkipped: c.name === "security" ? (extra.auditSkipped ?? null) : null,
      actor: extra.actor,
    };
    this.db.append({
      projectId: run.projectId,
      at: finishedAt,
      kind: "check.finished",
      payload: result,
    });
    if (result.flaky) {
      this.db.append({
        projectId: run.projectId,
        at: finishedAt,
        kind: "flaky.recorded",
        payload: { check: c.name, items: flakyItems, runId: run.id },
      });
    }
    return result;
  }

  fixStarted(
    run: PrRun,
    round: number,
    failures: VerificationFixRound["failures"],
    fixer: VerificationFixRound["fixer"],
    findings: string[] = [],
  ): VerificationFixRound {
    const fix: VerificationFixRound = {
      id: randomUUID(),
      runId: run.id,
      origin: "verification",
      prNumber: run.prNumber,
      round,
      kind: "fix",
      failures,
      findings,
      fixer,
      startedAt: this.at(),
      finishedAt: null,
      outcome: null,
      newHead: null,
      turnedGreen: [],
      costUsd: null,
      sourceSeq: null,
      update: null,
    };
    this.db.append({
      projectId: run.projectId,
      at: fix.startedAt,
      kind: "fix.started",
      payload: fix,
    });
    return fix;
  }

  /**
   * An update ("bring up to date", phase 4b): no fix round, no failures; the merge it answers.
   * `run` is the pull request's latest run, which the next run's end closes (`closeEarlierFix`).
   */
  updateStarted(
    run: PrRun,
    update: NonNullable<VerificationFixRound["update"]>,
    fixer: VerificationFixRound["fixer"],
  ): VerificationFixRound {
    const fix: VerificationFixRound = {
      id: randomUUID(),
      runId: run.id,
      origin: "verification",
      prNumber: run.prNumber,
      round: null,
      kind: "update",
      failures: [],
      findings: [],
      fixer,
      startedAt: this.at(),
      finishedAt: null,
      outcome: null,
      newHead: null,
      turnedGreen: [],
      costUsd: null,
      sourceSeq: null,
      update,
    };
    this.db.append({
      projectId: run.projectId,
      at: fix.startedAt,
      kind: "fix.started",
      payload: fix,
    });
    return fix;
  }

  fixFinished(
    projectId: string,
    fix: VerificationFixRound,
    end: Pick<VerificationFixRound, "outcome" | "newHead" | "turnedGreen" | "costUsd">,
  ): VerificationFixRound {
    const done = { ...fix, ...end, finishedAt: this.at() };
    this.db.append({ projectId, at: done.finishedAt, kind: "fix.finished", payload: done });
    return done;
  }

  /** The reviewer's findings, one `finding.recorded` each. */
  findings(run: PrRun, findings: VerificationReviewSubmission["findings"]): void {
    for (const f of findings) {
      this.db.append({
        projectId: run.projectId,
        at: this.at(),
        kind: "finding.recorded",
        payload: {
          id: randomUUID(),
          projectId: run.projectId,
          origin: "verification",
          prNumber: run.prNumber,
          runId: run.id,
          headSha: run.headSha,
          source: "reviewer",
          tool: null,
          ruleId: null,
          severity: null,
          cause: f.cause,
          path: f.path ?? null,
          lines: null,
          text: short(f.text),
          url: null,
          state: "open",
          touchedBy: null,
          confirmedBy: null,
          dismissedReason: null,
          reportedAt: null,
          at: this.at(),
        },
      });
    }
  }

  /**
   * The reviewer's lessons, cleaned as the factory's are, each `listed` (in no brief until the
   * learning loop promotes it); a lesson the project already has is seen again (`times`), never
   * recorded twice, and keeps its state (a retired or forgotten one stays out of briefs).
   */
  lessons(
    run: PrRun,
    lessons: VerificationReviewSubmission["lessons"],
    area: string | null,
    reviewerProvider: string | null,
  ): number {
    // Cleaned together (duplicates, secrets, the cap), each keeping the cause it came with.
    const kept = new Set(cleanLessons(lessons.map((l) => l.text)));
    const texts = lessons.flatMap((l) => {
      const text = cleanLessons([l.text])[0];
      return text && kept.delete(text) ? [{ text, cause: l.cause }] : [];
    });
    // Verification's own lessons only: a factory lesson copied by the intake is the factory's.
    const known = new Map(
      this.db
        .lessons(run.projectId)
        .filter((l) => l.origin === "verification")
        .map((l) => [l.key, l]),
    );
    let recorded = 0;
    for (const { text, cause } of texts) {
      const key = lessonKey(text);
      const seen = known.get(key);
      const at = this.at();
      if (seen) {
        this.db.append({
          projectId: run.projectId,
          at,
          kind: "lesson.changed",
          payload: { ...seen, times: seen.times + 1, lastSeenAt: at, changedAt: at },
        });
        continue;
      }
      this.db.append({
        projectId: run.projectId,
        at,
        kind: "lesson.recorded",
        payload: {
          id: createHash("sha256").update(`${run.projectId}\n${key}`).digest("hex").slice(0, 32),
          projectId: run.projectId,
          origin: "verification",
          text,
          key,
          cause,
          area,
          runId: run.id,
          prNumber: run.prNumber,
          reviewerProvider,
          times: 1,
          state: "listed",
          createdAt: at,
          lastSeenAt: at,
          changedAt: null,
          replacedBy: null,
          importedFrom: null,
        },
      });
      recorded += 1;
    }
    return recorded;
  }

  override(
    run: Pick<PrRun, "projectId" | "prNumber" | "headSha">,
    kind: VerificationOverride["kind"],
    checks: VerificationOverride["checks"],
    reason: string,
    through?: VerificationOverride["through"],
  ): VerificationOverride {
    const payload: VerificationOverride = {
      id: randomUUID(),
      projectId: run.projectId,
      origin: "verification",
      prNumber: run.prNumber,
      headSha: run.headSha,
      kind,
      checks,
      reason: short(reason),
      ...(through ? { through } : {}),
      at: this.at(),
    };
    this.db.append({
      projectId: run.projectId,
      at: payload.at,
      kind: "override.recorded",
      payload,
    });
    return payload;
  }

  escape(
    projectId: string,
    prNumber: number,
    mergeSha: string,
    revertPr: number,
    note: string,
  ): void {
    this.escapeOf({
      projectId,
      prNumber,
      mergeSha,
      source: "revert",
      ref: revertPr,
      shouldHaveCaught: "unknown",
      cause: "other",
      note,
    });
  }

  /**
   * An escape from any source: a revert, a `regression` issue, a person on the page, or (as a
   * `candidate`) a fix-forward. Confirmed unless said otherwise.
   */
  escapeOf(
    e: Omit<VerificationEscape, "id" | "origin" | "at" | "state" | "dismissedReason"> &
      Partial<Pick<VerificationEscape, "state">>,
  ): VerificationEscape {
    const payload: VerificationEscape = {
      ...e,
      state: e.state ?? "confirmed",
      dismissedReason: null,
      id: randomUUID(),
      origin: "verification",
      note: short(e.note),
      at: this.at(),
    };
    this.db.append({ projectId: e.projectId, at: payload.at, kind: "escape.recorded", payload });
    return payload;
  }

  /** A person's decision on a candidate: the escape as it now is, whole (`escape.changed`). */
  escapeChanged(e: VerificationEscape): VerificationEscape {
    const payload: VerificationEscape = { ...e, note: short(e.note) };
    this.db.append({ projectId: e.projectId, at: this.at(), kind: "escape.changed", payload });
    return payload;
  }
}

/** The longest common folder of the paths (at most three levels); null when they share none. */
export function areaOf(paths: readonly string[]): string | null {
  const folders = paths.map((p) => p.split("/").slice(0, -1));
  if (folders.length === 0) return null;
  const first = folders[0] as string[];
  const common: string[] = [];
  for (let i = 0; i < Math.min(3, first.length); i++) {
    if (folders.every((f) => f[i] === first[i])) common.push(first[i] as string);
    else break;
  }
  // A leading "/" leaves an empty first folder: paths that share only the root share no area.
  return common.join("/") || null;
}
