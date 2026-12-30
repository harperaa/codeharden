import type { PricedRow } from "./aggregate";

/** USD spent on one local day, by project (null: work of no project). */
type DaySpend = ReadonlyMap<string | null, number>;

/** Days kept: two months of them, for the monthly budgets and a check of the month before. */
const KEPT_DAYS = 70;

/**
 * What each day cost, for the budgets (§12.6). A month can hold tens of thousands of turns, and
 * budgets are checked while agents work, so only today is read each time. A day that is over
 * never changes (`DayShares`): it is read once and kept until the prices or the timezone change.
 */
export class DayTotals {
  private readonly past = new Map<string, DaySpend>();
  /** Today so far, for one round of sums (`refresh`). */
  private current: DaySpend | undefined;

  constructor(
    /** The rows of one local day, with its shares of turns that ran past midnight. */
    private readonly read: (day: string) => PricedRow[],
  ) {}

  clear(): void {
    this.past.clear();
    this.current = undefined;
  }

  /** Read today again for the sums that follow. */
  refresh(): void {
    this.current = undefined;
  }

  /** Read the days not known yet one at a time, letting other work run in between. */
  async load(days: readonly string[], today: string): Promise<void> {
    for (const day of days) {
      if (day >= today || this.past.has(day)) continue;
      this.of(day, today);
      await new Promise((resolve) => setImmediate(resolve));
    }
  }

  /** What some days cost together, for one project or (null) everything. */
  spent(days: readonly string[], today: string, projectId: string | null): number {
    let usd = 0;
    for (const day of days) {
      const spend = this.of(day, today);
      if (projectId) usd += spend.get(projectId) ?? 0;
      else for (const value of spend.values()) usd += value;
    }
    return Math.max(0, usd);
  }

  private of(day: string, today: string): DaySpend {
    const known = this.past.get(day) ?? (day === today ? this.current : undefined);
    if (known) return known;
    const spend = new Map<string | null, number>();
    for (const r of this.read(day)) {
      spend.set(r.projectId, (spend.get(r.projectId) ?? 0) + r.costUsd);
    }
    if (day < today) {
      if (this.past.size >= KEPT_DAYS) this.past.delete(this.past.keys().next().value as string);
      this.past.set(day, spend);
    } else {
      this.current = spend;
    }
    return spend;
  }
}
