import type {
  VerificationCause,
  VerificationFinding,
  VerificationFixer,
  VerificationFixRound,
} from "@codeden/contracts";
import { commonArea, folderOf } from "./learning-rules";
import type { PrCheck, PrRun } from "./record-db";

/**
 * Failures and corrections as the learning loop counts them
 * (`docs/codeharden-verification-design.md` §3.3, §3.4), read from the record by code: every
 * origin (verification's own runs and, once recorded, the factory's history), each with the cause
 * code set. An outside review tool's finding counts only once it is `addressed` (a resolved
 * thread, a fixed alert, a person's confirmation): an edit to its lines is not proof of a fix.
 * Nothing here reads a finding's text.
 */

/** One failure of a cause on a run, where it happened. */
export interface FailureOccurrence {
  /** The run it belongs to; for an outside finding without one, the run on its head. */
  runId: string;
  prNumber: number;
  headSha: string;
  cause: VerificationCause;
  /** The folder it concerns: a finding's file's, else the run's common folder; null: unknown. */
  area: string | null;
  /** What failed: a check's name, or `finding`. */
  what: string;
  /** A file it names (a finding's); null for a check. */
  path: string | null;
  at: string;
}

/** A correction: a failure that a fix round turned green, or an outside finding addressed. */
export interface Correction {
  prNumber: number;
  cause: VerificationCause;
  /** Who fixed it, or `outside_addressed` for an outside finding confirmed addressed. */
  by: VerificationFixer["kind"] | "outside_addressed";
  what: string;
  at: string;
}

/** The run a finding belongs to: its own, else the newest run on its head. */
function runOfFinding(f: VerificationFinding, runs: readonly PrRun[]): PrRun | undefined {
  if (f.runId) return runs.find((r) => r.id === f.runId);
  return runs
    .filter((r) => r.projectId === f.projectId && r.prNumber === f.prNumber)
    .filter((r) => r.headSha === f.headSha)
    .at(-1);
}

/**
 * Every failure of the rows, one per run, cause, area and kind of failure: a failed check with a
 * cause, a reviewer's finding, and an outside finding once addressed.
 */
export function failureOccurrences(
  runs: readonly PrRun[],
  checks: readonly PrCheck[],
  findings: readonly VerificationFinding[],
): FailureOccurrence[] {
  const byId = new Map(runs.map((r) => [r.id, r]));
  const out = new Map<string, FailureOccurrence>();
  const add = (o: FailureOccurrence) => {
    const key = `${o.runId}\n${o.cause}\n${o.area ?? ""}\n${o.what}`;
    if (!out.has(key)) out.set(key, o);
  };
  for (const c of checks) {
    if (c.state !== "fail" || c.cause === null) continue;
    const run = byId.get(c.runId);
    if (!run) continue;
    add({
      runId: run.id,
      prNumber: c.prNumber,
      headSha: c.headSha,
      cause: c.cause,
      area: commonArea(run.areas),
      what: c.check,
      path: null,
      at: c.finishedAt,
    });
  }
  for (const f of findings) {
    if (f.source === "outside_review" && f.state !== "addressed") continue;
    const run = runOfFinding(f, runs);
    if (!run) continue;
    add({
      runId: run.id,
      prNumber: f.prNumber,
      headSha: f.headSha,
      cause: f.cause,
      area: (f.path ? folderOf(f.path) : null) ?? commonArea(run.areas),
      what: "finding",
      path: f.path,
      at: f.at,
    });
  }
  return [...out.values()];
}

/** The causes each run failed with: what a lesson's effect is measured on. */
export function causesByRun(
  failures: readonly FailureOccurrence[],
): Map<string, Set<VerificationCause>> {
  const out = new Map<string, Set<VerificationCause>>();
  for (const f of failures) {
    const set = out.get(f.runId) ?? new Set<VerificationCause>();
    set.add(f.cause);
    out.set(f.runId, set);
  }
  return out;
}

/**
 * Every correction: each failure a finished fix round carried whose check it turned green, with
 * the cause code set and who fixed it; and each outside finding confirmed addressed.
 */
export function corrections(
  fixes: readonly VerificationFixRound[],
  findings: readonly VerificationFinding[],
  /** When each outside finding was first recorded as addressed (its `finding.changed`). */
  addressedAt: ReadonlyMap<string, string> = new Map(),
): Correction[] {
  const latest = new Map<string, VerificationFixRound>();
  for (const f of fixes) latest.set(f.id, f);
  const out: Correction[] = [];
  for (const fix of latest.values()) {
    if (fix.finishedAt === null) continue;
    const green = new Set<string>(fix.turnedGreen);
    for (const failure of fix.failures) {
      if (failure.cause === null || !green.has(failure.check)) continue;
      out.push({
        prNumber: fix.prNumber,
        cause: failure.cause,
        by: fix.fixer.kind,
        what: failure.check,
        at: fix.finishedAt,
      });
    }
  }
  for (const f of findings) {
    if (f.source !== "outside_review" || f.state !== "addressed") continue;
    out.push({
      prNumber: f.prNumber,
      cause: f.cause,
      by: "outside_addressed",
      what: f.tool ?? "outside review",
      // Dated when it was confirmed addressed, as a fix round by when it finished.
      at: addressedAt.get(f.id) ?? f.at,
    });
  }
  return out.sort((a, b) => a.at.localeCompare(b.at));
}
