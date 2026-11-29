import {
  type CloudBackendId,
  type CloudUsage,
  type ComputeUsageEntry,
  computeCostUsd,
  type HardenComputeLine,
  type HardenComputeQuery,
  type HardenComputeReport,
  type HardenUncountableRun,
  hardenSandboxPrice,
  memoryGbHours,
  type UsageSource,
} from "@codeden/contracts";
import { dayKey } from "../../services/usage/aggregate";
import type { ComputeLedgerDb } from "./ledger-db";

/**
 * The compute ledger's bookkeeping (`docs/codeharden-cloud-sandboxes.md` §10.3): a sandbox run's
 * usage priced from the dated table (or the provider's own dollars), split between the local
 * days it ran on, so budgets and the monthly spending cap count each day's share.
 */

/** One run to book: finished (`endedAt`), or still going (`endedAt` null: up to now). */
export interface RunBooking {
  runId: string;
  backend: CloudBackendId;
  sandbox: string;
  recordId: string | null;
  sessionId: string | null;
  projectId: string | null;
  source: UsageSource | null;
  startedAt: number;
  endedAt: number | null;
  memoryMb: number;
  /** The sandbox's region (null: the provider's default): the price row is the region's. */
  region: string | null;
  /**
   * The most an hour of this sandbox can cost (every vCPU busy, plus memory;
   * `CloudExecutionBackend.hourlyUpperUsd`); null when neither a price nor its driver can say.
   */
  boundHourlyUsd: number | null;
  /** The run ended and its usage couldn't be read: it is booked at its upper bound. */
  usageUnknown?: boolean;
  /** What the provider reported for the run; null figures are unknown. */
  usage: CloudUsage;
  /** Dollars the provider reported itself; null when it reports none. */
  reportedCostUsd: number | null;
  /** The sandbox's first run: its creation is priced with it. */
  created: boolean;
  /** A run still going is booked up to this instant (the lifecycle's clock); default now. */
  asOf?: number;
}

export interface ComputeLedgerDeps {
  db: ComputeLedgerDb;
  /** The timezone days and months are counted in: the usage settings'. */
  timezone: () => string;
  now: () => number;
}

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;

/**
 * The start of the local day after the one `from` falls on: its midnight, which is on a whole
 * minute in every timezone. Steps by hours, then by minutes.
 */
function nextDayStart(from: number, tz: string): number {
  const day = dayKey(from, tz);
  let t = Math.floor(from / MINUTE) * MINUTE;
  while (dayKey(t + HOUR, tz) === day) t += HOUR;
  while (dayKey(t + MINUTE, tz) === day) t += MINUTE;
  return t + MINUTE;
}

/** The run's span cut at local midnights: each day and its milliseconds. */
export function daySpans(start: number, end: number, tz: string): { day: string; ms: number }[] {
  const spans: { day: string; ms: number }[] = [];
  let at = start;
  while (at < end) {
    const next = Math.min(end, nextDayStart(at, tz));
    spans.push({ day: dayKey(at, tz), ms: next - at });
    at = next;
  }
  if (spans.length === 0) spans.push({ day: dayKey(start, tz), ms: 0 });
  return spans;
}

/** `total` shared out by `weights`, whole numbers that add up to it; null stays null. */
function share(total: number | null, weights: number[]): (number | null)[] {
  if (total === null) return weights.map(() => null);
  const sum = weights.reduce((a, w) => a + w, 0);
  if (sum === 0) return weights.map((_, i) => (i === 0 ? total : 0));
  let left = total;
  return weights.map((w, i) => {
    if (i === weights.length - 1) return left;
    const part = Math.round((total * w) / sum);
    left -= part;
    return part;
  });
}

const round6 = (n: number) => Math.round(n * 1e6) / 1e6;

const isUnknown = (r: ComputeUsageEntry) => r.costSource === "usage-unknown";

export class ComputeLedger {
  private zone: () => string;

  constructor(private readonly deps: ComputeLedgerDeps) {
    this.zone = deps.timezone;
  }

  get db(): ComputeLedgerDb {
    return this.deps.db;
  }

  timezone(): string {
    return this.zone();
  }

  /** Count days in `zone` from now on (the usage settings' timezone, once they exist). */
  useTimezone(zone: () => string): void {
    this.zone = zone;
  }

  /** Today in the usage timezone, and the first day of its month. */
  today(): { day: string; month: string } {
    const day = dayKey(this.deps.now(), this.timezone());
    return { day, month: `${day.slice(0, 7)}-01` };
  }

  /** The rows a run makes: one per local day it ran on. Pure apart from the clock. */
  rowsFor(run: RunBooking): ComputeUsageEntry[] {
    const end = run.endedAt ?? Math.max(run.startedAt, run.asOf ?? this.deps.now());
    const spans = daySpans(run.startedAt, end, this.timezone());
    const weights = spans.map((s) => s.ms);
    const cpu = share(run.usage.activeCpuMs, weights);
    const ingress = share(run.usage.ingressBytes, weights);
    const egress = share(run.usage.egressBytes, weights);
    const wallTotal = end - run.startedAt;
    const price = run.usageUnknown ? null : hardenSandboxPrice(run.backend, run.region);
    const live = run.endedAt === null;
    const reported = run.usageUnknown ? null : run.reportedCostUsd;
    return spans.map((span, i) => {
      const gbHours = memoryGbHours(run.memoryMb, span.ms);
      const usage = {
        activeCpuMs: cpu[i] ?? null,
        ingressBytes: ingress[i] ?? null,
        egressBytes: egress[i] ?? null,
      };
      const created = run.created && i === 0;
      // The most this share can have cost: every vCPU busy for its wall time, plus memory.
      const bound =
        run.boundHourlyUsd === null
          ? null
          : round6(
              (run.boundHourlyUsd * span.ms) / HOUR +
                (created ? (hardenSandboxPrice(run.backend, run.region)?.creationUsd ?? 0) : 0),
            );
      let cost: number;
      let costSource: ComputeUsageEntry["costSource"];
      let boundUsd: number | null = null;
      if (reported !== null) {
        cost = round6(wallTotal > 0 ? (reported * span.ms) / wallTotal : i === 0 ? reported : 0);
        costSource = "reported";
      } else if (price) {
        cost = computeCostUsd(usage, gbHours, price, created);
        costSource = live && usage.activeCpuMs === null ? "estimated-live" : "estimated";
        // A run still going is checked against the cap at the most it can have cost so far.
        if (live) boundUsd = bound === null ? null : Math.max(cost, bound);
      } else {
        // No price and no reported dollars: never zero. The upper bound when it can be told;
        // when it can't, the row is uncountable and the backend's month is `unknown`.
        cost = bound ?? 0;
        costSource = live ? "estimated-live" : "usage-unknown";
        boundUsd = bound;
      }
      return {
        id: `${run.runId}@${span.day}`,
        runId: run.runId,
        day: span.day,
        backend: run.backend,
        sandbox: run.sandbox,
        recordId: run.recordId,
        sessionId: run.sessionId,
        projectId: run.projectId,
        source: run.source,
        runStartedAt: new Date(run.startedAt).toISOString(),
        runEndedAt: live ? null : new Date(end).toISOString(),
        wallMs: span.ms,
        activeCpuMs: usage.activeCpuMs,
        memoryGbHours: round6(gbHours),
        ingressBytes: usage.ingressBytes,
        egressBytes: usage.egressBytes,
        costUsd: cost,
        costSource,
        priceAsOf: price?.asOf ?? null,
        boundUsd,
      };
    });
  }

  /** Book a run, replacing what was booked for it before. Throws `LedgerUnavailable`. */
  book(run: RunBooking): ComputeUsageEntry[] {
    const rows = this.rowsFor(run);
    this.deps.db.replaceRuns([run.runId], rows);
    return rows;
  }

  /** What `backend`'s sandboxes cost this month so far (measured). Throws `LedgerUnavailable`. */
  monthUsd(backend: CloudBackendId): number {
    const { month } = this.today();
    const rows = this.deps.db.rows({ fromDay: month, backend });
    return round6(rows.reduce((a, r) => a + r.costUsd, 0));
  }

  /**
   * What the spending cap counts of `backend`'s month: finished runs at their cost, runs still
   * going (and runs whose usage was never read) at their upper bound. `uncountable` names a run
   * whose cost can't be bounded at all: the month is then unknown. Throws `LedgerUnavailable`.
   */
  capMonth(backend: CloudBackendId): {
    usd: number;
    liveBound: boolean;
    uncountable: (HardenUncountableRun & { live: boolean }) | null;
  } {
    const { month } = this.today();
    let usd = 0;
    let liveBound = false;
    let uncountable: (HardenUncountableRun & { live: boolean }) | null = null;
    for (const r of this.deps.db.rows({ fromDay: month, backend })) {
      const bounded =
        r.costSource !== "reported" &&
        r.costSource !== "entered" &&
        (r.runEndedAt === null || isUnknown(r));
      if (!bounded) {
        usd += r.costUsd;
        continue;
      }
      if (r.boundUsd === null) {
        // A live run without a bound has no figure to enter yet (`live`): only once it ended.
        uncountable ??= {
          runId: r.runId,
          sandbox: r.sandbox,
          startedAt: r.runStartedAt,
          endedAt: r.runEndedAt ?? new Date(this.deps.now()).toISOString(),
          live: r.runEndedAt === null,
        };
        continue;
      }
      liveBound ||= r.runEndedAt === null;
      usd += Math.max(r.costUsd, r.boundUsd);
    }
    return { usd: round6(usd), liveBound, uncountable };
  }

  /**
   * Book a finished run whose cost couldn't be bounded at `amountUsd`, the figure a person read
   * from the provider's bill (F3): its rows keep their days and times, share the amount by wall
   * time, and become `entered`. Only a finished run with an unbounded row is settled; anything
   * else is refused, so a known cost is never overwritten. Throws `LedgerUnavailable`.
   */
  settleRun(
    backend: CloudBackendId,
    runId: string,
    amountUsd: number,
  ): { ok: true } | { ok: false; reason: string } {
    const rows = this.deps.db.rows({ backend }).filter((r) => r.runId === runId);
    if (rows.length === 0) return { ok: false, reason: "The ledger has no such run" };
    if (rows.some((r) => r.runEndedAt === null)) {
      return { ok: false, reason: "The run is still going: its cost is entered once it ends" };
    }
    if (!rows.some((r) => r.boundUsd === null && r.costSource === "usage-unknown")) {
      return { ok: false, reason: "The run's cost is already counted: nothing to enter" };
    }
    const wall = rows.reduce((a, r) => a + r.wallMs, 0);
    const settled = rows.map((r, i) => ({
      ...r,
      costUsd: round6(wall > 0 ? (amountUsd * r.wallMs) / wall : i === 0 ? amountUsd : 0),
      costSource: "entered" as const,
      boundUsd: null,
    }));
    this.deps.db.replaceRuns([runId], settled);
    return { ok: true };
  }

  /** Totals of one sandbox (all its runs). Throws `LedgerUnavailable`. */
  sandboxTotals(backend: CloudBackendId, sandbox: string) {
    const rows = this.deps.db.rows({ backend, sandbox });
    return {
      costUsd: round6(rows.reduce((a, r) => a + r.costUsd, 0)),
      wallMs: rows.reduce((a, r) => a + r.wallMs, 0),
      activeCpuMs: rows.some((r) => r.activeCpuMs !== null)
        ? rows.reduce((a, r) => a + (r.activeCpuMs ?? 0), 0)
        : null,
      rows: rows.length,
    };
  }

  /** What compute cost since `fromDay` (inclusive), for budgets and factory limits. */
  spendSince(filter: {
    fromDay: string;
    projectId?: string | null;
    sessionIds?: ReadonlySet<string>;
  }): number {
    const rows = this.deps.db.rows({ fromDay: filter.fromDay });
    const total = rows
      .filter(
        (r) =>
          (!filter.projectId || r.projectId === filter.projectId) &&
          (!filter.sessionIds || (r.sessionId !== null && filter.sessionIds.has(r.sessionId))),
      )
      .reduce((a, r) => a + r.costUsd, 0);
    return round6(total);
  }

  /** The cost of a session's current run so far, and how long it ran (the hourly warning). */
  runCost(runId: string): { costUsd: number; wallMs: number } {
    const rows = this.deps.db.rows({}).filter((r) => r.runId === runId);
    return {
      costUsd: round6(rows.reduce((a, r) => a + r.costUsd, 0)),
      wallMs: rows.reduce((a, r) => a + r.wallMs, 0),
    };
  }

  /** The Usage page's compute section: per session, project and who started the work. */
  report(
    query: HardenComputeQuery,
    names: {
      session: (id: string) => string | null;
      project: (id: string) => string | null;
      source: (source: UsageSource) => string;
    },
  ): Omit<HardenComputeReport, "ledger"> {
    const rows = this.deps.db
      .rows({ fromDay: query.from, toDay: query.to })
      .filter((r) => !query.projectId || r.projectId === query.projectId);
    const group = (keyOf: (r: ComputeUsageEntry) => [string, string]): HardenComputeLine[] => {
      const lines = new Map<string, HardenComputeLine & { ids: Set<string> }>();
      for (const r of rows) {
        const [key, label] = keyOf(r);
        const line = lines.get(key) ?? {
          key,
          label,
          runs: 0,
          wallMs: 0,
          costUsd: 0,
          live: false,
          ids: new Set<string>(),
        };
        line.ids.add(r.runId);
        line.runs = line.ids.size;
        line.wallMs += r.wallMs;
        line.costUsd = round6(line.costUsd + r.costUsd);
        line.live ||= r.costSource === "estimated-live";
        lines.set(key, line);
      }
      return [...lines.values()]
        .map(({ ids: _ids, ...line }) => line)
        .sort((a, b) => b.costUsd - a.costUsd || a.label.localeCompare(b.label));
    };
    return {
      query,
      totalUsd: round6(rows.reduce((a, r) => a + r.costUsd, 0)),
      estimated: rows.every((r) => r.costSource !== "reported"),
      bySession: group((r) => [
        r.sessionId ?? `sandbox:${r.sandbox}`,
        (r.sessionId && names.session(r.sessionId)) ?? r.sandbox,
      ]),
      byProject: group((r) => [
        r.projectId ?? "none",
        (r.projectId && names.project(r.projectId)) ?? "No project",
      ]),
      bySource: group((r) => [r.source ?? "unknown", r.source ? names.source(r.source) : "—"]),
    };
  }
}

/** The ledger of each server, by its database (one per server in a process, as in tests). */
const LEDGERS = new WeakMap<object, ComputeLedger>();

/** Make `ledger` the one `hardenComputeUsd` reads for the server with `db`. */
export function registerComputeLedger(db: object, ledger: ComputeLedger): void {
  LEDGERS.set(db, ledger);
}

/**
 * Compute spending since `fromDay`, for upstream's budgets and factory limits (one call site
 * each in `usage-service.ts`): 0 on a server without the fork's sandboxes. A ledger that can't
 * be read adds nothing here; while it can't, no new paid sandbox starts (`spend.ts`), so no
 * spending goes uncounted for long, and the Sandboxes page and the Usage page say so.
 */
export function hardenComputeUsd(
  db: object,
  filter: { fromDay: string; projectId?: string | null; sessionIds?: ReadonlySet<string> },
): number {
  const ledger = LEDGERS.get(db);
  if (!ledger) return 0;
  try {
    return ledger.spendSince(filter);
  } catch {
    return 0;
  }
}
