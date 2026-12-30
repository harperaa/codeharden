import type { AgentEventOf, ModelPrice } from "@codeden/contracts";
import { and, asc, desc, eq, gte, lt, max, sql } from "drizzle-orm";
import type { Db } from "../../db/client";
import { events } from "../../db/schema";
import { dayOf, dayStart, type LedgerRow, type PricedRow } from "./aggregate";
import { hasTokens, ledgerTokens, reportedCost } from "./ledger";
import { type CostRow, costOf } from "./prices";

/** What a turn had used by the end of a local day, as its ledger row would have held it. */
interface DayEnd {
  day: string;
  used: ReturnType<typeof ledgerTokens> & Pick<CostRow, "reportedCostUsd" | "uncosted">;
}

/** Usage reports read at a time while looking for a turn's last one of a day: mostly the first. */
const PAGE = 10;
/**
 * Turns kept with their day ends: 50 agents working through every night of the half year that a
 * 90-day report reads (it compares with the 90 days before) are 9,000. Full, it takes 8 MB. One
 * that isn't kept is read again from the log, in a fraction of a millisecond.
 */
const KEPT = 10_000;

/**
 * The share of each local day in a turn that ran past midnight (§12.6): what it had used by the
 * end of the day less what it had used by the end of the day before. The ledger holds a turn's
 * total only, and the days depend on the user's timezone, so the figures at each midnight come
 * from the turn's own reports in the event log. The shares always add up to the turn's total. A
 * share can be negative: what a turn showed at midnight was an estimate, or moved to the next
 * turn (`ClaudeTurnUsage`, background work).
 *
 * A day that is over never changes: later reports only add to later days. So its figure is read
 * once per turn.
 */
export class DayShares {
  /** By turn, least recently used first. */
  private readonly ends = new Map<string, { last: string; ends: DayEnd[] }>();
  /** Where each local day begins in the log. */
  private readonly starts = new Map<string, number>();
  private timeZone: string | undefined;

  constructor(private readonly db: Db) {}

  /** Forget what was read. */
  clear(): void {
    this.ends.clear();
    this.starts.clear();
  }

  /** A row per day of a turn whose first and last report fall on different days. */
  split(row: LedgerRow, updatedAt: string, prices: ModelPrice[], timeZone: string): PricedRow[] {
    if (timeZone !== this.timeZone) this.clear();
    this.timeZone = timeZone;
    const last = dayOf(updatedAt, timeZone);
    const { uncosted, ...rest } = row;
    const total = { ...rest, ...costOf({ ...rest, uncosted }, prices) };
    const out: PricedRow[] = [];
    let before: Share = NOTHING;
    for (const { day, used } of this.dayEnds(row, last, timeZone)) {
      const { reportedCostUsd: _, uncosted: __, ...tokens } = used;
      const { provider, model } = row;
      const at: Share = { ...tokens, ...costOf({ ...used, provider, model }, prices) };
      out.push({ ...rest, ...growth(at, before), day, shared: true });
      before = at;
    }
    out.push({ ...rest, ...growth(total, before), day: last, shared: out.length > 0 });
    return out;
  }

  /** The turn's figures at the end of each day it reported on before `last`, oldest first. */
  private dayEnds(row: LedgerRow, last: string, timeZone: string): DayEnd[] {
    const key = `${row.sessionId}\n${row.turnId}`;
    const known = this.ends.get(key);
    this.ends.delete(key);
    const entry = known?.last === last ? known : { last, ends: this.read(row, last, timeZone) };
    if (this.ends.size >= KEPT) this.ends.delete(this.ends.keys().next().value as string);
    this.ends.set(key, entry);
    return entry.ends;
  }

  private read(row: LedgerRow, last: string, timeZone: string): DayEnd[] {
    const first = dayOf(row.ts, timeZone);
    const ends: DayEnd[] = [];
    for (let day = last; day > first; ) {
      const end = this.lastBefore(row, day, timeZone);
      if (!end) break;
      ends.push(end);
      day = end.day;
    }
    return ends.reverse();
  }

  /** The turn's last report before a day began. */
  private lastBefore(row: LedgerRow, before: string, timeZone: string): DayEnd | undefined {
    let seq = this.startOf(before, timeZone);
    for (;;) {
      const page = this.db
        .select({ seq: events.seq, ts: events.ts, payload: events.payload })
        .from(events)
        .where(
          and(
            eq(events.sessionId, row.sessionId),
            lt(events.seq, seq),
            // The `+` keeps SQLite on the session's own events instead of every usage report.
            sql`+${events.type} = 'agent.usage.updated'`,
          ),
        )
        .orderBy(desc(events.seq))
        .limit(PAGE)
        .all();
      for (const e of page) {
        const { turnId, usage } = e.payload as AgentEventOf<"usage.updated">;
        if (turnId !== row.turnId || !hasTokens(usage)) continue;
        const day = dayOf(e.ts, timeZone);
        // A clock that was set back leaves later days before the day's start in the log.
        if (day >= before) continue;
        const uncosted = usage.uncosted?.length ? usage.uncosted : null;
        const used = { ...ledgerTokens(usage), reportedCostUsd: reportedCost(usage), uncosted };
        return { day, used };
      }
      const oldest = page.at(-1);
      if (!oldest || page.length < PAGE || oldest.ts < row.ts) return undefined;
      seq = oldest.seq;
    }
  }

  /** The first event of a local day, found by halving the log, which is in order of time. */
  private startOf(day: string, timeZone: string): number {
    const known = this.starts.get(day);
    if (known !== undefined) return known;
    const start = dayStart(day, timeZone).toISOString();
    let low = 1;
    let high =
      (this.db
        .select({ seq: max(events.seq) })
        .from(events)
        .get()?.seq ?? 0) + 1;
    while (low < high) {
      const mid = Math.floor((low + high) / 2);
      const e = this.db
        .select({ seq: events.seq, ts: events.ts })
        .from(events)
        .where(gte(events.seq, mid))
        .orderBy(asc(events.seq))
        .limit(1)
        .get();
      if (!e || e.ts >= start) high = mid;
      else low = e.seq + 1;
    }
    this.starts.set(day, low);
    return low;
  }
}

type Share = Pick<
  PricedRow,
  | "inputTokens"
  | "outputTokens"
  | "cacheReadTokens"
  | "cacheWriteTokens"
  | "reasoningTokens"
  | "costUsd"
  | "costSource"
  | "unpriced"
>;

const NOTHING: Share = {
  inputTokens: 0,
  outputTokens: 0,
  cacheReadTokens: 0,
  cacheWriteTokens: 0,
  reasoningTokens: 0,
  costUsd: 0,
  costSource: "reported",
  unpriced: false,
};

/** What was added between two figures of one turn. Its cost is reported only when both were. */
function growth(now: Share, before: Share): Share {
  const known = before === NOTHING || before.costSource === now.costSource;
  return {
    inputTokens: now.inputTokens - before.inputTokens,
    outputTokens: now.outputTokens - before.outputTokens,
    cacheReadTokens: now.cacheReadTokens - before.cacheReadTokens,
    cacheWriteTokens: now.cacheWriteTokens - before.cacheWriteTokens,
    reasoningTokens: now.reasoningTokens - before.reasoningTokens,
    costUsd: Math.round((now.costUsd - before.costUsd) * 1e9) / 1e9,
    costSource: known ? now.costSource : "estimated",
    unpriced: now.unpriced,
  };
}
