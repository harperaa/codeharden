import type {
  VerificationCheckName,
  VerificationEscape,
  VerificationFixRound,
  VerificationMeasures,
  VerificationOverride,
  VerificationRecord,
  VerificationRunState,
} from "@codeden/contracts";
import type { PrCheck, PrRun } from "./record-db";

/**
 * The measures of `docs/codeharden-verification-design.md` §3.3, as pure functions over rows:
 * no database, no clock. A figure whose denominator is 0 is null, never 0.
 *
 * Definitions, where the design leaves a choice:
 * - The window is `[from, to)`.
 * - Only pull requests the record knows (with at least one run) count: a merge the record never
 *   saw is not a verification fact.
 * - A pull request is *finished* in it when its last run (by start) ended `passed`, `failed` or
 *   `needs_person` in it, or it merged in it. It is *verified* when it is finished and a `passed`
 *   run of it ended in the window. Time to verified runs to the first such run's end: a pass
 *   before the window doesn't make a pull request verified in it.
 * - Percentiles are nearest-rank over the sorted values (the median is p50).
 */

/** A pull request merge, read from upstream's log (verification doesn't record merges itself). */
export interface MeasureMerge {
  projectId: string;
  prNumber: number;
  at: string;
}

/** Everything the measures read. */
export interface MeasureRows {
  runs: PrRun[];
  checks: PrCheck[];
  fixes: VerificationFixRound[];
  overrides: VerificationOverride[];
  escapes: VerificationEscape[];
  merges: MeasureMerge[];
}

export interface MeasureWindow {
  from: string;
  to: string;
  /** The fix-round limit (`FactoryTuning.maxFixAttempts`); 2 unless given. */
  fixLimit?: number;
}

const ENDED: ReadonlySet<VerificationRunState> = new Set(["passed", "failed", "needs_person"]);
const REUSABLE: ReadonlySet<VerificationCheckName> = new Set(["review", "security", "local_tests"]);
const FLAKY_CHECKED: ReadonlySet<VerificationCheckName> = new Set(["ci", "local_tests"]);

export const prKey = (projectId: string, prNumber: number) => `${projectId}#${prNumber}`;
const ms = (iso: string) => Date.parse(iso);

/** Nearest-rank percentile of `values` (0 < p ≤ 1); null when there are none. */
export function percentile(values: number[], p: number): number | null {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const index = Math.min(sorted.length - 1, Math.max(0, Math.ceil(p * sorted.length) - 1));
  return sorted[index] ?? null;
}

/** `part ÷ whole`, or null when `whole` is 0. */
export const ratio = (part: number, whole: number): number | null =>
  whole === 0 ? null : part / whole;

const decided = (c: PrCheck) => c.state === "pass" || c.state === "fail";

const countBy = <K extends string>(keys: K[]): Partial<Record<K, number>> => {
  const out: Partial<Record<K, number>> = {};
  for (const key of keys) out[key] = (out[key] ?? 0) + 1;
  return out;
};

/** The pull requests of the rows, each with its runs oldest first. */
function runsByPr(runs: PrRun[]): Map<string, PrRun[]> {
  const out = new Map<string, PrRun[]>();
  for (const run of runs) {
    const key = prKey(run.projectId, run.prNumber);
    const list = out.get(key);
    if (list) list.push(run);
    else out.set(key, [run]);
  }
  for (const list of out.values()) {
    list.sort((a, b) => ms(a.startedAt) - ms(b.startedAt) || a.id.localeCompare(b.id));
  }
  return out;
}

/** `[from, to)` as a test on an ISO time. */
export function windowTest(window: { from: string; to: string }): (iso: string | null) => boolean {
  const from = ms(window.from);
  const to = ms(window.to);
  return (iso) => iso !== null && ms(iso) >= from && ms(iso) < to;
}

/**
 * The pull requests finished in the window (each with its runs, oldest first), the verified ones
 * among them, and the keys of those merged in it.
 */
export function finishedIn(
  rows: Pick<MeasureRows, "runs" | "merges">,
  window: { from: string; to: string },
): { finished: PrRun[][]; verified: PrRun[][]; mergedIn: Set<string> } {
  const inWindow = windowTest(window);
  const mergedIn = new Set(
    rows.merges.filter((m) => inWindow(m.at)).map((m) => prKey(m.projectId, m.prNumber)),
  );
  const finished: PrRun[][] = [];
  const verified: PrRun[][] = [];
  for (const [key, runs] of runsByPr(rows.runs)) {
    const last = runs[runs.length - 1];
    if (!last) continue;
    const ended = ENDED.has(last.state) && inWindow(last.finishedAt);
    if (!ended && !mergedIn.has(key)) continue;
    finished.push(runs);
    if (runs.some((r) => r.state === "passed" && inWindow(r.finishedAt))) verified.push(runs);
  }
  return { finished, verified, mergedIn };
}

/** Compute every measure of §3.3 over the window. */
export function computeMeasures(rows: MeasureRows, window: MeasureWindow): VerificationMeasures {
  const inWindow = windowTest(window);
  const limit = window.fixLimit ?? 2;
  // Fix rounds only: an update after another merge (phase 4b) uses no round.
  const roundRows = rows.fixes.filter((f) => f.kind === "fix");
  const fixesOf = (runs: PrRun[]) => {
    const ids = new Set(runs.map((r) => r.id));
    return roundRows.filter((f) => ids.has(f.runId));
  };
  const { finished, verified, mergedIn } = finishedIn(rows, window);

  // First pass: the first run passed and no fix round started from it.
  const firstPass = finished.filter((runs) => {
    const first = runs[0];
    return first?.state === "passed" && !roundRows.some((f) => f.runId === first.id);
  }).length;

  const toVerified = verified.flatMap((runs) => {
    const start = runs[0];
    const passed = runs.find((r) => r.state === "passed" && inWindow(r.finishedAt));
    return start && passed?.finishedAt ? [ms(passed.finishedAt) - ms(start.startedAt)] : [];
  });

  const firstFeedback = rows.runs
    .filter((run) => inWindow(run.startedAt))
    .flatMap((run) => {
      const fails = rows.checks
        .filter((c) => c.runId === run.id && c.state === "fail")
        .map((c) => ms(c.finishedAt));
      return fails.length ? [Math.min(...fails) - ms(run.startedAt)] : [];
    });

  const finishedRunIds = new Set(finished.flatMap((runs) => runs.map((r) => r.id)));
  const cost =
    rows.checks
      .filter((c) => finishedRunIds.has(c.runId))
      .reduce((sum, c) => sum + (c.costUsd ?? 0), 0) +
    rows.fixes
      .filter((f) => finishedRunIds.has(f.runId))
      .reduce((sum, f) => sum + (f.costUsd ?? 0), 0);

  const fixRounds = { mean: null as number | null, zero: 0, one: 0, twoOrMore: 0, limitReached: 0 };
  let totalRounds = 0;
  for (const runs of finished) {
    const rounds = fixesOf(runs).length;
    totalRounds += rounds;
    const last = runs[runs.length - 1];
    if (rounds >= limit && last?.state !== "passed") fixRounds.limitReached += 1;
    else if (rounds === 0) fixRounds.zero += 1;
    else if (rounds === 1) fixRounds.one += 1;
    else fixRounds.twoOrMore += 1;
  }
  fixRounds.mean = ratio(totalRounds, finished.length);

  const windowChecks = rows.checks.filter((c) => inWindow(c.finishedAt));
  const failed = new Map<string, PrCheck>();
  for (const c of windowChecks) {
    if (c.state !== "fail") continue;
    const key = `${prKey(c.projectId, c.prNumber)}#${c.headSha}#${c.check}`;
    if (!failed.has(key)) failed.set(key, c);
  }
  const failures = [...failed.values()];

  const reuseResults = windowChecks.filter((c) => REUSABLE.has(c.check) && decided(c));
  const flakyResults = windowChecks.filter(
    (c) => FLAKY_CHECKED.has(c.check) && c.reused === null && decided(c),
  );

  const windowOverrides = rows.overrides.filter((o) => inWindow(o.at));

  const passedPrs = new Set(
    rows.runs.filter((r) => r.state === "passed").map((r) => prKey(r.projectId, r.prNumber)),
  );
  const verifiedMerges = [...mergedIn].filter((key) => passedPrs.has(key)).length;
  const escapes = rows.escapes.filter((e) => mergedIn.has(prKey(e.projectId, e.prNumber)));

  const durations = new Map<VerificationCheckName, number[]>();
  for (const c of windowChecks) {
    if (c.reused !== null || !decided(c)) continue;
    const list = durations.get(c.check);
    if (list) list.push(c.durationMs);
    else durations.set(c.check, [c.durationMs]);
  }
  const slowestChecks = [...durations]
    .map(([check, values]) => ({
      check,
      results: values.length,
      p50Ms: percentile(values, 0.5) ?? 0,
      p90Ms: percentile(values, 0.9) ?? 0,
    }))
    .sort((a, b) => b.p90Ms - a.p90Ms || a.check.localeCompare(b.check));

  return {
    finishedPrs: finished.length,
    verifiedPrs: verified.length,
    firstPassRate: ratio(firstPass, finished.length),
    timeToVerified: { medianMs: percentile(toVerified, 0.5), p90Ms: percentile(toVerified, 0.9) },
    timeToFirstFeedbackMs: percentile(firstFeedback, 0.5),
    costPerVerifiedUsd:
      verified.length === 0 ? null : Math.round((cost / verified.length) * 1e6) / 1e6,
    fixRounds,
    failuresByCheck: countBy(failures.map((c) => c.check)),
    failuresByCause: countBy(failures.map((c) => c.cause ?? "other")),
    reuseRate: ratio(reuseResults.filter((c) => c.reused !== null).length, reuseResults.length),
    flakyRate: ratio(flakyResults.filter((c) => c.flaky).length, flakyResults.length),
    overrides: {
      accept: windowOverrides.filter((o) => o.kind === "accept").length,
      acknowledge: windowOverrides.filter((o) => o.kind === "acknowledge").length,
      merged_unverified: windowOverrides.filter((o) => o.kind === "merged_unverified").length,
    },
    escapes: {
      count: escapes.length,
      verifiedMerges,
      rate: ratio(escapes.length, verifiedMerges),
      byCheck: countBy(escapes.map((e) => e.shouldHaveCaught)),
    },
    slowestChecks,
  };
}

/**
 * The measure rows a list of records gives (runs, checks and fix rounds as they last stood;
 * overrides and escapes as recorded). Merges come from upstream's log, so the caller adds them.
 */
export function measureRowsOf(
  records: VerificationRecord[],
  merges: MeasureMerge[] = [],
): MeasureRows {
  const runs = new Map<string, PrRun>();
  const fixes = new Map<string, VerificationFixRound>();
  const rows: MeasureRows = { runs: [], checks: [], fixes: [], overrides: [], escapes: [], merges };
  // Only a confirmed escape counts; a candidate or a dismissed one is listed apart (`latestEscapes`).
  rows.escapes = latestEscapes(records).filter((e) => e.state === "confirmed");
  for (const record of [...records].sort((a, b) => a.seq - b.seq)) {
    switch (record.kind) {
      // A preflight (no pull request or head) is not a run of a pull request: it counts in no
      // first-run or pass measure (§3.1, "Preflight").
      case "run.started":
      case "run.finished": {
        const r = record.payload;
        if (r.prNumber !== null && r.headSha !== null) {
          runs.set(r.id, { ...r, prNumber: r.prNumber, headSha: r.headSha });
        }
        break;
      }
      case "check.finished": {
        const c = record.payload;
        if (c.prNumber !== null && c.headSha !== null) {
          rows.checks.push({ ...c, prNumber: c.prNumber, headSha: c.headSha });
        }
        break;
      }
      case "fix.started":
      case "fix.finished":
        fixes.set(record.payload.id, record.payload);
        break;
      case "override.recorded":
        rows.overrides.push(record.payload);
        break;
      default:
        break;
    }
  }
  rows.runs = [...runs.values()];
  rows.fixes = [...fixes.values()];
  return rows;
}

/** Every escape as it now stands: an `escape.changed` replaces the one it carries, in `seq` order. */
export function latestEscapes(records: VerificationRecord[]): VerificationEscape[] {
  const out = new Map<string, VerificationEscape>();
  for (const r of [...records].sort((a, b) => a.seq - b.seq)) {
    if (r.kind === "escape.recorded" || r.kind === "escape.changed")
      out.set(r.payload.id, r.payload);
  }
  return [...out.values()];
}
