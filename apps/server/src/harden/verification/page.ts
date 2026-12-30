import type {
  VerificationCause,
  VerificationCauseSeries,
  VerificationEscape,
  VerificationFinding,
  VerificationMeasures,
  VerificationOpenItem,
  VerificationPage,
  VerificationPageDays,
  VerificationProcessEvent,
  VerificationProjectView,
  VerificationTrendPoint,
} from "@codeden/contracts";
import { localDay } from "../../services/factory/policy";
import { activeCount } from "./active-count";
import {
  computeMeasures,
  latestEscapes,
  type MeasureMerge,
  type MeasureRows,
  measureRowsOf,
} from "./measures";
import {
  caughtBeforeOf,
  ciDocsOnlyOf,
  classesOf,
  originsOf,
  outsideOf,
  type PreflightRows,
  processOf,
  waitingOf,
} from "./measures-process";
import { mergeOrder, type VerifiedPr } from "./merge-order";
import type { PrRun, VerificationRecordDb } from "./record-db";
import { emptyTracked, type TrackedProject } from "./track/tracker";

/**
 * The Verification page (`docs/codeharden-verification-design.md` §3.5, phase 3a), built from the
 * record's rows and nothing else: the measures over the window per project and over all of them,
 * one point per local day for the trend, the top five causes per day, the open items and the
 * escapes. Pure over its inputs, so a test can give it rows and a clock.
 */

export interface PageProject {
  id: string;
  mode: boolean;
  active: boolean;
  /** Open pull request numbers as last synced: a needs-you or failed run on a closed one is done. */
  openPrs: ReadonlySet<number>;
  /** The project's fix-round limit (`maxFixAttempts`). */
  fixLimit: number;
  /** The outside review tools a person confirmed, and the unconfirmed names seen (phase 3b). */
  confirmedTools?: readonly string[];
  seenTools?: readonly string[];
  /** Factory items whose pull request has no known head (the intake's state). */
  factoryWithoutHead?: number;
  /** Open pull requests verified on their current head, with their files (the merge order). */
  verified?: readonly VerifiedPr[];
  /** Releases, nightly runs and syncs as followed on GitHub (`track/`); absent: none. */
  tracked?: TrackedProject;
}

/** What the page reads beside the measure rows (phase 3b). */
export interface PageExtra {
  process: VerificationProcessEvent[];
  preflights: PreflightRows[];
  findings: VerificationFinding[];
  /** Every escape as it now stands, candidates and dismissed ones included. */
  escapes: VerificationEscape[];
  intakeSkipped: number;
}

export const emptyExtra = (): PageExtra => ({
  process: [],
  preflights: [],
  findings: [],
  escapes: [],
  intakeSkipped: 0,
});

export interface PageInput {
  days: VerificationPageDays;
  now: Date;
  /** Why the record can't be used; null when it can. */
  record: string | null;
  projects: PageProject[];
  rows: MeasureRows;
  extra?: PageExtra;
}

const OPEN_MAX = 100;
const ESCAPES_MAX = 50;
const TOP_CAUSES = 5;

/** Local days ending today, oldest first (the Dashboard trend's days). */
export function windowDays(now: Date, days: number): string[] {
  const out: string[] = [];
  for (let i = days - 1; i >= 0; i--) {
    out.push(localDay(new Date(now.getFullYear(), now.getMonth(), now.getDate() - i, 12)));
  }
  return out;
}

/** The local midnight a `YYYY-MM-DD` day starts at, as an ISO instant. */
function dayStart(day: string): string {
  const [y, m, d] = day.split("-").map(Number) as [number, number, number];
  return new Date(y, m - 1, d).toISOString();
}

/** When a window of `days` local days ending today starts. */
export const windowStart = (now: Date, days: number): string =>
  dayStart(windowDays(now, days)[0] as string);

function nextDayStart(day: string): string {
  const [y, m, d] = day.split("-").map(Number) as [number, number, number];
  return new Date(y, m - 1, d + 1).toISOString();
}

/** The rows of some projects only. */
function rowsOf(rows: MeasureRows, ids: ReadonlySet<string>): MeasureRows {
  const runs = rows.runs.filter((r) => ids.has(r.projectId));
  const runIds = new Set(runs.map((r) => r.id));
  return {
    runs,
    checks: rows.checks.filter((c) => ids.has(c.projectId)),
    fixes: rows.fixes.filter((f) => runIds.has(f.runId)),
    overrides: rows.overrides.filter((o) => ids.has(o.projectId)),
    escapes: rows.escapes.filter((e) => ids.has(e.projectId)),
    merges: rows.merges.filter((m) => ids.has(m.projectId)),
  };
}

/** Each day's measures, over that local day alone. */
function daily(rows: MeasureRows, range: string[], fixLimit: number): VerificationMeasures[] {
  return range.map((day) =>
    computeMeasures(rows, { from: dayStart(day), to: nextDayStart(day), fixLimit }),
  );
}

function series(range: string[], perDay: VerificationMeasures[]): VerificationTrendPoint[] {
  return perDay.map((m, i) => ({
    day: range[i] as string,
    finishedPrs: m.finishedPrs,
    firstPassRate: m.firstPassRate,
    timeToVerifiedMs: m.timeToVerified.medianMs,
    costPerVerifiedUsd: m.costPerVerifiedUsd,
  }));
}

/** The five causes with the most failures in the window, each counted per day. */
function causeSeries(perDayMeasures: VerificationMeasures[]): VerificationCauseSeries[] {
  const perDay = perDayMeasures.map((m) => m.failuresByCause);
  const totals = new Map<VerificationCause, number>();
  for (const day of perDay) {
    for (const [cause, n] of Object.entries(day) as Array<[VerificationCause, number]>) {
      totals.set(cause, (totals.get(cause) ?? 0) + n);
    }
  }
  return [...totals]
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .slice(0, TOP_CAUSES)
    .map(([cause]) => ({ cause, counts: perDay.map((d) => d[cause] ?? 0) }));
}

/**
 * Each pull request's latest run, when it is still running, or ended needing a person, failed or
 * not verified on a pull request that is still open. In that order, then running; newest first.
 */
export function openItems(rows: MeasureRows, project: PageProject): VerificationOpenItem[] {
  const latest = new Map<number, PrRun>();
  for (const run of rows.runs) {
    // The factory's own work is shown and acted on in its panel; open items are verification's.
    if (run.projectId !== project.id || run.origin === "factory") continue;
    const seen = latest.get(run.prNumber);
    if (!seen || Date.parse(run.startedAt) >= Date.parse(seen.startedAt))
      latest.set(run.prNumber, run);
  }
  const rank = { needs_person: 0, failed: 1, not_verified: 2, running: 3 } as const;
  const out: VerificationOpenItem[] = [];
  for (const run of latest.values()) {
    const { state } = run;
    if (state === "passed" || state === "superseded" || state === "abandoned" || state === "error")
      continue;
    if (run.state !== "running" && !project.openPrs.has(run.prNumber)) continue;
    // The current result of each check: the last row recorded for it in this run.
    const current = new Map<string, MeasureRows["checks"][number]>();
    for (const c of rows.checks) if (c.runId === run.id) current.set(c.check, c);
    const failed = [...current.values()].filter((c) => c.state === "fail");
    const failures = failed.slice(0, 20).map((c) => ({ check: c.check, cause: c.cause }));
    out.push({
      prNumber: run.prNumber,
      runId: run.id,
      headSha: run.headSha,
      state,
      why:
        state === "not_verified"
          ? failed
              .map((c) => c.detail)
              .join("; ")
              .slice(0, 1000) || null
          : null,
      failures,
      // A round whose dispatch was refused (`not_sent`) was released, as `roundsUsed` counts.
      fixRounds: rows.fixes.filter(
        (f) => f.runId === run.id && f.kind === "fix" && f.outcome !== "not_sent",
      ).length,
      startedAt: run.startedAt,
      finishedAt: run.finishedAt,
      accepted: rows.overrides.some(
        (o) =>
          o.kind === "accept" &&
          o.projectId === project.id &&
          o.prNumber === run.prNumber &&
          o.headSha === run.headSha,
      ),
    });
  }
  return out
    .sort(
      (a, b) => rank[a.state] - rank[b.state] || Date.parse(b.startedAt) - Date.parse(a.startedAt),
    )
    .slice(0, OPEN_MAX);
}

/** The whole page. */
export function buildPage(input: PageInput): VerificationPage {
  const range = windowDays(input.now, input.days);
  const first = range[0] as string;
  const window = { from: dayStart(first), to: nextDayStart(range.at(-1) as string) };
  const inWindow = (iso: string) => iso >= window.from && iso < window.to;
  const ids = new Set(input.projects.map((p) => p.id));
  const allRows = rowsOf(input.rows, ids);
  const extra = input.extra ?? emptyExtra();
  const of = <T extends { projectId: string }>(list: readonly T[], keep: ReadonlySet<string>) =>
    list.filter((x) => keep.has(x.projectId));
  const preflightsOf = (keep: ReadonlySet<string>) =>
    extra.preflights.filter((p) => keep.has(p.run.projectId));
  const newestFirst = (list: VerificationEscape[]) =>
    list
      .filter((e) => inWindow(new Date(e.at).toISOString()))
      .sort((a, b) => Date.parse(b.at) - Date.parse(a.at))
      .slice(0, ESCAPES_MAX);
  const projects: VerificationProjectView[] = input.projects.map((p) => {
    const one = new Set([p.id]);
    const rows = rowsOf(allRows, one);
    const perDay = daily(rows, range, p.fixLimit);
    const w = { ...window, fixLimit: p.fixLimit };
    const process = of(extra.process, one);
    return {
      projectId: p.id,
      mode: p.mode,
      active: p.active,
      measures: computeMeasures(rows, w),
      series: series(range, perDay),
      causes: causeSeries(perDay),
      runs: rows.runs.filter((r) => inWindow(new Date(r.startedAt).toISOString())).length,
      open: openItems(rows, p),
      // The sidebar badge's count, per project. `rows.runs` is oldest first (record order),
      // as `activeCount` expects.
      inVerification: activeCount(rows.runs, one),
      escapes: newestFirst(rows.escapes),
      // Candidates wait for a person whenever they were recorded.
      escapeCandidates: of(extra.escapes, one)
        .filter((e) => e.state === "candidate")
        .sort((a, b) => Date.parse(b.at) - Date.parse(a.at))
        .slice(0, ESCAPES_MAX),
      process: processOf(process, w),
      waiting: waitingOf(rows, process, w),
      caughtBefore: caughtBeforeOf(preflightsOf(one), rows, w),
      ciDocsOnly: ciDocsOnlyOf(rows, w),
      classes: classesOf(rows, w),
      origins: originsOf(rows, w),
      outside: outsideOf(of(extra.findings, one), p.confirmedTools ?? [], p.seenTools ?? [], w),
      factoryWithoutHead: p.factoryWithoutHead ?? 0,
      mergeOrder: mergeOrder(p.verified ?? []),
      // Beside the measures, never in them: pull request figures keep their definitions.
      ...(p.tracked ?? emptyTracked()),
    };
  });
  const allProcess = of(extra.process, ids);
  return {
    days: input.days,
    range,
    generatedAt: input.now.toISOString(),
    record: input.record,
    all: {
      measures: computeMeasures(allRows, window),
      series: series(range, daily(allRows, range, 2)),
      waiting: waitingOf(allRows, allProcess, window),
      caughtBefore: caughtBeforeOf(preflightsOf(ids), allRows, window),
      ciDocsOnly: ciDocsOnlyOf(allRows, window),
      origins: originsOf(allRows, window),
    },
    projects,
    intakeSkipped: extra.intakeSkipped,
  };
}

/** What the page reads beside the measure rows: process, preflights, findings, every escape. */
export function pageExtra(db: VerificationRecordDb, intakeSkipped: number): PageExtra {
  return {
    process: db.processes(),
    preflights: db.preflights().map((run) => ({ run, checks: db.preflightChecks(run.id) })),
    findings: db.findings(),
    escapes: latestEscapes(db.records({ kinds: ["escape.recorded", "escape.changed"] })),
    intakeSkipped,
  };
}

/** The rows the page reads from the record, with the merges upstream's sync knows. */
export function pageRows(db: VerificationRecordDb, merges: MeasureMerge[]): MeasureRows {
  return measureRowsOf(
    db.records({
      kinds: [
        "run.started",
        "run.finished",
        "check.finished",
        "fix.started",
        "fix.finished",
        "override.recorded",
        "escape.recorded",
        "escape.changed",
      ],
    }),
    merges,
  );
}
