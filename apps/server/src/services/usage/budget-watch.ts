import { statSync } from "node:fs";
import type {
  BudgetStatus,
  InboxItem,
  RateLimitWindow,
  UsageBudget,
  UsageSettings,
} from "@codeden/contracts";
import { inArray, max } from "drizzle-orm";
import type { Db } from "../../db/client";
import { inboxItems, projects } from "../../db/schema";
import { usageLedger } from "../../db/schema-usage";
import type { EventStore } from "../../events/store";
import { dayKey, daysBetween } from "./aggregate";
import { type AlertSpec, budgetAlerts, budgetStatus, periodStart, rateLimitAlerts } from "./alerts";
import type { DayTotals } from "./day-totals";

/** Least time between two checks for incoming usage: agents report it after every response. */
const CHECK_EVERY_MS = 15_000;

export interface BudgetWatchOptions {
  db: Db;
  store: EventStore;
  settings: () => UsageSettings;
  /** `usage-settings.json`: when it was last written says since when its budgets stand. */
  settingsFile: string;
  totals: DayTotals;
  timezone: () => string;
  today: () => string;
  now: () => number;
  /** The latest reading of every provider's rate-limit windows. */
  windows: () => RateLimitWindow[];
  /** CodeHarden: what a budget's sandboxes cost from the day `start` to `day`. */
  compute: (start: string, day: string, budget: UsageBudget) => number;
  /** Delay before a check after usage arrives (default 1.5 s). */
  delayMs?: number;
  log?: (message: string) => void;
}

/**
 * Raises an inbox item for every budget and rate-limit window past its threshold (§12.6). It
 * checks shortly after usage arrives, when the settings change, and when the server starts and
 * stops. The first check of a new day also takes in the day before, and usage is always followed
 * by a check, so a budget crossed in the last seconds of a day still gets its alert.
 */
export class BudgetWatch {
  private timer: ReturnType<typeof setTimeout> | undefined;
  private unsubscribe: (() => void) | undefined;
  private lastCheck = 0;
  /** The day last checked. Once it is over it is checked again, with the day after it. */
  private checkedDay: string | undefined;
  private checking = false;
  private stopped = false;

  constructor(private readonly opts: BudgetWatchOptions) {}

  start(): void {
    this.checkedDay = this.dayLeftOff();
    this.unsubscribe = this.opts.store.subscribe((batch) => {
      if (batch.some((e) => e.type === "agent.usage.updated")) this.schedule();
    });
    this.schedule(true);
  }

  /** What arrived since the last check is checked now: the next start may be days away. */
  stop(): void {
    this.stopped = true;
    this.unsubscribe?.();
    const due = this.timer !== undefined || this.checking;
    clearTimeout(this.timer);
    this.timer = undefined;
    if (!due) return;
    try {
      this.raise(this.alerts(this.today()));
    } catch (error) {
      this.opts.log?.(`usage: the last alert check failed: ${String(error)}`);
    }
  }

  /** The budgets, prices or timezone changed: only what is spent from now on is news. */
  settingsChanged(): void {
    this.checkedDay = undefined;
    this.schedule(true);
  }

  /** Where every budget stands on a day (today by default). */
  statuses(day = this.today()): BudgetStatus[] {
    const today = this.today();
    this.opts.totals.refresh();
    return this.opts.settings().budgets.map((b) => {
      const start = periodStart(b.period, day);
      const spent = this.opts.totals.spent(daysBetween(start, day), today, b.projectId);
      return budgetStatus(b, spent + this.opts.compute(start, day, b), start);
    });
  }

  /** `statuses`, reading a month not read before without holding up the server. */
  async loadStatuses(): Promise<BudgetStatus[]> {
    await this.load([this.today()]);
    return this.statuses();
  }

  async check(): Promise<InboxItem[]> {
    this.checking = true;
    try {
      const today = this.today();
      await this.load(this.days(today));
      if (this.stopped) return [];
      const items = this.raise(this.alerts(today));
      this.checkedDay = today;
      return items;
    } finally {
      this.checking = false;
    }
  }

  // ---------------------------------------------------------------- internals

  private today(): string {
    return this.opts.today();
  }

  /** The days to check: today, and first the one last checked if that is over. */
  private days(today: string): string[] {
    const { checkedDay } = this;
    return checkedDay && checkedDay < today ? [checkedDay, today] : [today];
  }

  private async load(days: string[]): Promise<void> {
    const budgets = this.opts.settings().budgets;
    const needed = days.flatMap((day) =>
      budgets.flatMap((b) => daysBetween(periodStart(b.period, day), day)),
    );
    await this.opts.totals.load([...new Set(needed)], this.today());
  }

  private alerts(today: string): AlertSpec[] {
    const names = new Map(
      this.opts.db
        .select({ id: projects.id, name: projects.name })
        .from(projects)
        .all()
        .map((p) => [p.id, p.name]),
    );
    const nameOf = (id: string) => names.get(id) ?? "Project";
    return [
      ...this.days(today).flatMap((day) => budgetAlerts(this.statuses(day), nameOf, today)),
      ...rateLimitAlerts(this.opts.windows(), this.opts.settings().rateLimitWarnPercent),
    ];
  }

  /**
   * The last day with usage: the server may have stopped before it could check it (a crash, a
   * power cut). Not when the budgets changed after that day.
   */
  private dayLeftOff(): string | undefined {
    if (this.opts.settings().budgets.length === 0) return undefined;
    const last = this.opts.db
      .select({ at: max(usageLedger.updatedAt) })
      .from(usageLedger)
      .get();
    const written = statSync(this.opts.settingsFile, { throwIfNoEntry: false })?.mtimeMs;
    if (!last?.at || written === undefined) return undefined;
    const timezone = this.opts.timezone();
    const day = dayKey(last.at, timezone);
    return dayKey(written, timezone) <= day ? day : undefined;
  }

  /** Check soon. `changed`: not because of usage, so without keeping checks apart. */
  private schedule(changed = false): void {
    if (this.stopped || (this.timer && !changed)) return;
    clearTimeout(this.timer);
    const delay = this.opts.delayMs ?? 1500;
    const wait = Math.max(delay, CHECK_EVERY_MS - (Date.now() - this.lastCheck));
    this.timer = setTimeout(
      () => {
        this.timer = undefined;
        this.lastCheck = Date.now();
        this.check().catch((error: unknown) => {
          // Stopped in the middle: the database closed, and `stop` made the last check.
          if (!this.stopped) this.opts.log?.(`usage: alert check failed: ${String(error)}`);
        });
      },
      changed ? delay : wait,
    );
    this.timer.unref?.();
  }

  /** Raise the alerts not raised before: their ids say which budget, period and level. */
  private raise(alerts: AlertSpec[]): InboxItem[] {
    const specs = [...new Map(alerts.map((s) => [s.id, s])).values()];
    if (specs.length === 0) return [];
    const ids = specs.map((s) => s.id);
    const existing = new Set(
      this.opts.db
        .select({ id: inboxItems.id })
        .from(inboxItems)
        .where(inArray(inboxItems.id, ids))
        .all()
        .map((r) => r.id),
    );
    const now = new Date(this.opts.now()).toISOString();
    const items: InboxItem[] = specs
      .filter((s) => !existing.has(s.id))
      .map((s) => ({
        id: s.id,
        kind: "message",
        status: "open",
        priority: s.priority,
        // A budget alert: the user decides whether to keep spending.
        notify: "needs_you",
        title: s.title,
        body: s.body,
        projectId: s.projectId,
        sessionId: null,
        threadId: null,
        itemId: null,
        requestId: null,
        issue: null,
        pr: null,
        automationRunId: null,
        createdAt: now,
        updatedAt: now,
        resolvedAt: null,
        resolution: null,
      }));
    if (items.length > 0) {
      this.opts.store.append(
        items.map((item) => ({ type: "inbox.created", sessionId: null, payload: { item } })),
      );
    }
    return items;
  }
}
