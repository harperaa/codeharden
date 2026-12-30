import type {
  VerificationCaughtBefore,
  VerificationChangeClass,
  VerificationCheckResult,
  VerificationCiDocsOnly,
  VerificationClassRow,
  VerificationCommandClass,
  VerificationFinding,
  VerificationOrigin,
  VerificationOriginRow,
  VerificationOutsideView,
  VerificationProcessEvent,
  VerificationProcessRow,
  VerificationRun,
  VerificationWaiting,
} from "@codeden/contracts";
import {
  computeMeasures,
  finishedIn,
  type MeasureRows,
  percentile,
  prKey,
  ratio,
  windowTest,
} from "./measures";
import type { PrRun } from "./record-db";

/**
 * The phase 3b measures of `docs/codeharden-verification-design.md` §3.3, pure over rows like
 * `measures.ts`: waiting, process records, caught before the pull request, CI on docs-only
 * pushes, and the splits by change class and by origin. A figure whose denominator is 0 is null.
 *
 * Definitions, where the design leaves a choice:
 * - A wait on a person runs from a `needs_person` run's end to whatever moved the pull request on
 *   first: its next run, a person's accept of it, or its merge. A wait still open isn't counted.
 * - "Verified to merged" runs from the last passed run's end before the merge to the merge.
 * - A preflight is linked to the pull request its session opened next (the first verification run
 *   whose session is the preflight's and that started after it).
 * - A head's CI time is its run's first executed `ci` result's duration (run start to CI's result).
 * - A pull request's change class is its latest verification run's.
 */

export interface Window {
  from: string;
  to: string;
  fixLimit?: number;
}

/** A preflight run with its stage 0 checks (`preflight_runs`, `preflight_checks`). */
export interface PreflightRows {
  run: VerificationRun;
  checks: VerificationCheckResult[];
}

const ms = (iso: string) => Date.parse(iso);

const figure = (values: number[]) => ({
  count: values.length,
  medianMs: percentile(values, 0.5),
  p90Ms: percentile(values, 0.9),
});

/** Time waiting on a person and on approvals, over pull requests finished in the window. */
export function waitingOf(
  rows: MeasureRows,
  process: readonly VerificationProcessEvent[],
  window: Window,
): VerificationWaiting {
  const inWindow = windowTest(window);
  const { finished, mergedIn } = finishedIn(rows, window);
  const needsPerson: number[] = [];
  for (const runs of finished) {
    const first = runs[0];
    if (!first) continue;
    const key = prKey(first.projectId, first.prNumber);
    const merge = rows.merges.find((m) => prKey(m.projectId, m.prNumber) === key);
    for (const run of runs) {
      if (run.state !== "needs_person" || !run.finishedAt) continue;
      const from = ms(run.finishedAt);
      const ends = [
        ...runs
          .filter((r) => ms(r.startedAt) >= from && r.id !== run.id)
          .map((r) => ms(r.startedAt)),
        ...rows.overrides
          .filter(
            (o) =>
              o.kind === "accept" &&
              o.projectId === run.projectId &&
              o.prNumber === run.prNumber &&
              ms(o.at) >= from,
          )
          .map((o) => ms(o.at)),
        ...(merge && ms(merge.at) >= from ? [ms(merge.at)] : []),
      ];
      if (ends.length) needsPerson.push(Math.min(...ends) - from);
    }
  }
  const toMerge: number[] = [];
  for (const m of rows.merges) {
    if (!mergedIn.has(prKey(m.projectId, m.prNumber))) continue;
    const passed = rows.runs
      .filter(
        (r) =>
          r.projectId === m.projectId &&
          r.prNumber === m.prNumber &&
          r.state === "passed" &&
          r.finishedAt !== null &&
          ms(r.finishedAt) <= ms(m.at),
      )
      .map((r) => ms(r.finishedAt as string));
    if (passed.length) toMerge.push(ms(m.at) - Math.max(...passed));
  }
  const approvals = process.filter((p) => p.cause === "approval_wait" && inWindow(p.endedAt));
  const byClass: VerificationWaiting["approvals"]["byClass"] = {};
  for (const p of approvals) {
    const cls: VerificationCommandClass = p.commandClass ?? "other";
    const row = byClass[cls] ?? { count: 0, totalMs: 0 };
    row.count += 1;
    row.totalMs += p.waitedMs;
    byClass[cls] = row;
  }
  const waits = approvals.map((p) => p.waitedMs);
  return {
    needsPerson: figure(needsPerson),
    verifiedToMerge: figure(toMerge),
    approvals: {
      count: approvals.length,
      totalMs: waits.reduce((a, b) => a + b, 0),
      medianMs: percentile(waits, 0.5),
      byClass,
    },
  };
}

/** Process records ended in the window, by cause, most time lost first. */
export function processOf(
  process: readonly VerificationProcessEvent[],
  window: Window,
): VerificationProcessRow[] {
  const inWindow = windowTest(window);
  const out = new Map<VerificationProcessRow["cause"], VerificationProcessRow>();
  for (const p of process) {
    if (!inWindow(p.endedAt)) continue;
    const row = out.get(p.cause) ?? { cause: p.cause, count: 0, waitedMs: 0 };
    row.count += 1;
    row.waitedMs += p.waitedMs;
    out.set(p.cause, row);
  }
  return [...out.values()].sort((a, b) => b.waitedMs - a.waitedMs || b.count - a.count);
}

/** The newest result of each check, in the order recorded. */
function current<T extends { check: string }>(checks: readonly T[]): Map<string, T> {
  const out = new Map<string, T>();
  for (const c of checks) out.set(c.check, c);
  return out;
}

/** Preflights with a failure whose pull request opened with that failure gone. */
export function caughtBeforeOf(
  preflights: readonly PreflightRows[],
  rows: MeasureRows,
  window: Window,
): VerificationCaughtBefore {
  const inWindow = windowTest(window);
  let failed = 0;
  let caught = 0;
  for (const p of preflights) {
    if (!inWindow(p.run.startedAt)) continue;
    const failing = [...current(p.checks).values()].filter((c) => c.state === "fail");
    if (failing.length === 0) continue;
    failed += 1;
    const session = p.run.requestedBy.sessionId ?? p.run.prSession.sessionId;
    if (!session) continue;
    const opened = rows.runs
      .filter(
        (r) =>
          r.origin === "verification" &&
          r.prSession.sessionId === session &&
          ms(r.startedAt) >= ms(p.run.startedAt),
      )
      .sort((a, b) => ms(a.startedAt) - ms(b.startedAt))[0];
    if (!opened) continue;
    const onPr = current(rows.checks.filter((c) => c.runId === opened.id));
    // Caught only when each failure passed on the pull request; a check not run there yet isn't.
    if (failing.every((f) => onPr.get(f.check)?.state === "pass")) caught += 1;
  }
  return { failed, caught, rate: ratio(caught, failed) };
}

/** Heads whose push changed documentation only, on which the listed CI ran. */
export function ciDocsOnlyOf(rows: MeasureRows, window: Window): VerificationCiDocsOnly {
  const inWindow = windowTest(window);
  const seen = new Set<string>();
  let headsWithCi = 0;
  let docsOnlyWithCi = 0;
  let ciMs = 0;
  const runs = [...rows.runs].sort((a, b) => ms(a.startedAt) - ms(b.startedAt));
  for (const run of runs) {
    const key = `${prKey(run.projectId, run.prNumber)}#${run.headSha}`;
    if (seen.has(key) || !inWindow(run.startedAt)) continue;
    const ci = rows.checks.find(
      (c) =>
        c.runId === run.id &&
        c.check === "ci" &&
        c.reused === null &&
        (c.state === "pass" || c.state === "fail"),
    );
    if (!ci) continue;
    seen.add(key);
    headsWithCi += 1;
    if (run.pushDocsOnly === true) {
      docsOnlyWithCi += 1;
      ciMs += ci.durationMs;
    }
  }
  return { headsWithCi, docsOnlyWithCi, rate: ratio(docsOnlyWithCi, headsWithCi), ciMs };
}

/** The rows of the pull requests whose runs `keep` selects (all their runs, checks and so on). */
function rowsWhere(rows: MeasureRows, keep: (runs: PrRun[]) => boolean): MeasureRows {
  const byPr = new Map<string, PrRun[]>();
  for (const r of rows.runs) {
    const key = prKey(r.projectId, r.prNumber);
    byPr.set(key, [...(byPr.get(key) ?? []), r]);
  }
  const prs = new Set([...byPr].filter(([, runs]) => keep(runs)).map(([key]) => key));
  const runs = rows.runs.filter((r) => prs.has(prKey(r.projectId, r.prNumber)));
  const ids = new Set(runs.map((r) => r.id));
  const has = (x: { projectId: string; prNumber: number }) =>
    prs.has(prKey(x.projectId, x.prNumber));
  return {
    runs,
    checks: rows.checks.filter((c) => ids.has(c.runId)),
    fixes: rows.fixes.filter((f) => ids.has(f.runId)),
    overrides: rows.overrides.filter(has),
    escapes: rows.escapes.filter(has),
    merges: rows.merges.filter(has),
  };
}

const latest = (runs: PrRun[]) =>
  [...runs].sort((a, b) => ms(a.startedAt) - ms(b.startedAt)).at(-1) as PrRun;

const CLASSES: VerificationChangeClass[] = ["docs_only", "small", "ordinary", "sensitive"];

/** First pass, cost per verified pull request and escapes per change class. */
export function classesOf(rows: MeasureRows, window: Window): VerificationClassRow[] {
  const own = rowsWhere(rows, (runs) => runs.every((r) => r.origin === "verification"));
  return CLASSES.flatMap((changeClass) => {
    const sub = rowsWhere(own, (runs) => latest(runs).changeClass === changeClass);
    if (sub.runs.length === 0) return [];
    const m = computeMeasures(sub, window);
    if (m.finishedPrs === 0 && m.escapes.verifiedMerges === 0) return [];
    return [
      {
        changeClass,
        finishedPrs: m.finishedPrs,
        firstPassRate: m.firstPassRate,
        costPerVerifiedUsd: m.costPerVerifiedUsd,
        verifiedMerges: m.escapes.verifiedMerges,
        escapes: m.escapes.count,
        escapeRate: m.escapes.rate,
      },
    ];
  });
}

/** The headline figures per origin: the factory's history beside verification's own runs. */
export function originsOf(rows: MeasureRows, window: Window): VerificationOriginRow[] {
  const origins: VerificationOrigin[] = ["factory", "verification"];
  return origins.flatMap((origin) => {
    const sub = rowsWhere(rows, (runs) => latest(runs).origin === origin);
    if (sub.runs.length === 0) return [];
    const m = computeMeasures(sub, window);
    if (m.finishedPrs === 0) return [];
    return [
      {
        origin,
        finishedPrs: m.finishedPrs,
        firstPassRate: m.firstPassRate,
        costPerVerifiedUsd: m.costPerVerifiedUsd,
        fixRoundsMean: m.fixRounds.mean,
      },
    ];
  });
}

/**
 * The Outside review heading: each confirmed tool's findings recorded in the window, by state,
 * the unconfirmed names seen, and the possibly addressed findings a person may confirm.
 */
export function outsideOf(
  findings: readonly VerificationFinding[],
  confirmed: readonly string[],
  seen: readonly string[],
  window: Window,
): VerificationOutsideView {
  const inWindow = windowTest(window);
  const confirmedSet = new Set(confirmed.map((n) => n.toLowerCase()));
  // Only the tools confirmed now: a removed tool's findings stay in the record, off these figures.
  const outside = findings.filter(
    (f) =>
      f.source === "outside_review" &&
      inWindow(f.at) &&
      f.tool !== null &&
      confirmedSet.has(f.tool.toLowerCase()),
  );
  const tools = new Map<string, VerificationOutsideView["tools"][number]>();
  for (const f of outside) {
    const tool = f.tool ?? "unknown";
    const row = tools.get(tool) ?? {
      tool,
      findings: 0,
      open: 0,
      addressed: 0,
      possiblyAddressed: 0,
      dismissed: 0,
    };
    row.findings += 1;
    if (f.state === "addressed") row.addressed += 1;
    else if (f.state === "possibly_addressed") row.possiblyAddressed += 1;
    else if (f.state === "dismissed") row.dismissed += 1;
    else row.open += 1;
    tools.set(tool, row);
  }
  return {
    confirmed: [...confirmed],
    seen: [...new Set(seen)].filter((n) => !confirmedSet.has(n.toLowerCase())).slice(0, 50),
    tools: [...tools.values()].sort(
      (a, b) => b.findings - a.findings || a.tool.localeCompare(b.tool),
    ),
    possiblyAddressed: outside
      .filter((f) => f.state === "possibly_addressed")
      .slice(-20)
      .reverse()
      .map((f) => ({
        id: f.id,
        prNumber: f.prNumber,
        tool: f.tool,
        path: f.path,
        url: f.url,
        text: f.text,
      })),
  };
}
