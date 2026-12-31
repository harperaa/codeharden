import {
  type BillingMode,
  type BudgetsResponse,
  type GitHubPrRef,
  type InboxItem,
  type ProjectSpend,
  type RateLimitsResponse,
  type RateLimitWindow,
  type SessionSubagents,
  type SessionUsage,
  type UsageBudget,
  type UsageQuery,
  type UsageReport,
  UsageSettings,
  type UsageSettingsInit,
  type UsageSettingsResponse,
} from "@codeden/contracts";
import { and, eq, getTableColumns, inArray, lt, type SQL, sql } from "drizzle-orm";
import type { Db } from "../../db/client";
import { automations, githubPrs, projects, sessions } from "../../db/schema";
import { rateLimitWindows, usageLedger } from "../../db/schema-usage";
import type { EventStore } from "../../events/store";
import { hardenComputeUsd } from "../../harden/sandboxes/compute";
import { writeJsonFile } from "../../json-file";
import { loadUserJsonFile } from "../../user-json-file";
import { badRequest, notFound } from "../errors";
import { FILE_RESET_NOTICES, reportFileReset } from "../file-reset-notice";
import {
  addDays,
  dayKey,
  dayOf,
  dayStart,
  type LedgerRow,
  type PricedRow,
  priceRow,
  totalsOf,
} from "./aggregate";
import { periodStart, toWindow } from "./alerts";
import { backfillUsageLedger } from "./backfill";
import { BudgetWatch } from "./budget-watch";
import { DayShares } from "./day-shares";
import { DayTotals } from "./day-totals";
import { BUNDLED_PRICES } from "./prices";
import { buildReport, type ReportNames, toCsv } from "./report";
import { atOnce, each, inSlices, type Job } from "./slices";
import { sessionSubagents, subagentCosts } from "./subagents";

export interface UsageServiceOptions {
  db: Db;
  store: EventStore;
  /** `usage-settings.json` in the data directory. */
  settingsFile: string;
  /** How each provider is paid for (from login detection). */
  billing?: () => Promise<Record<string, BillingMode>>;
  /** Delay before checking budgets and limits after usage arrives (default 1.5 s). */
  alertDelayMs?: number;
  now?: () => number;
  log?: (message: string) => void;
}

/** Usage and cost reports, budgets and rate-limit alerts (§12.6), over the usage ledger. */
export class UsageService {
  private readonly shares: DayShares;
  private readonly totals = new DayTotals((day) => this.rows(day, day));
  private readonly watch: BudgetWatch;
  private cachedSettings: UsageSettings | undefined;
  /** The day it last was. */
  private latestDay = "";

  constructor(private readonly opts: UsageServiceOptions) {
    this.shares = new DayShares(opts.db);
    this.watch = new BudgetWatch({
      db: opts.db,
      store: opts.store,
      settings: () => this.settings(),
      settingsFile: opts.settingsFile,
      totals: this.totals,
      timezone: () => this.timezone(),
      today: () => this.today(),
      now: () => this.now(),
      windows: () => this.rateLimitWindows(),
      compute: (start, day, b) =>
        this.computeSince(start, b) - this.computeSince(addDays(day, 1), b),
      ...(opts.alertDelayMs !== undefined ? { delayMs: opts.alertDelayMs } : {}),
      ...(opts.log ? { log: opts.log } : {}),
    });
  }

  /** Backfill turns from before the ledger, then watch usage for budgets and limits. */
  start(): void {
    const added = backfillUsageLedger(this.opts.db);
    if (added > 0) this.opts.log?.(`usage: backfilled ${added} turns into the ledger`);
    this.watch.start();
  }

  stop(): void {
    this.watch.stop();
  }

  // ---------------------------------------------------------------- settings

  settings(): UsageSettings {
    if (!this.cachedSettings) {
      // A broken file is kept as a copy before the next save can overwrite the user's budgets.
      const { value, reset } = loadUserJsonFile(this.opts.settingsFile, UsageSettings);
      const { store, log } = this.opts;
      if (reset) reportFileReset(reset, FILE_RESET_NOTICES.usageSettings, { store, log });
      this.cachedSettings = value;
    }
    return this.cachedSettings;
  }

  settingsResponse(): UsageSettingsResponse {
    return { settings: this.settings(), bundledPrices: BUNDLED_PRICES };
  }

  saveSettings(input: UsageSettingsInit): UsageSettingsResponse {
    const parsed = UsageSettings.safeParse(input);
    if (!parsed.success) throw badRequest(parsed.error.issues[0]?.message ?? "Invalid settings");
    const ids = parsed.data.budgets.map((b) => b.id);
    if (new Set(ids).size !== ids.length) throw badRequest("Budget ids must be unique");
    this.settings(); // Load first: a broken file on disk is kept as a copy before this write.
    writeJsonFile(this.opts.settingsFile, parsed.data);
    this.cachedSettings = parsed.data;
    this.forgetDays();
    this.watch.settingsChanged();
    return this.settingsResponse();
  }

  timezone(): string {
    return this.settings().timezone ?? Intl.DateTimeFormat().resolvedOptions().timeZone;
  }

  today(): string {
    const today = dayKey(this.now(), this.timezone());
    // The clock was set back over midnight: a day read as over goes on.
    if (today < this.latestDay) this.forgetDays();
    this.latestDay = today;
    return today;
  }

  private forgetDays(): void {
    this.totals.clear();
    this.shares.clear();
  }

  // ---------------------------------------------------------------- reports

  async report(q: UsageQuery): Promise<UsageReport> {
    if (q.from > q.to) throw badRequest("`from` must not be after `to`");
    const length = Math.round((Date.parse(q.to) - Date.parse(q.from)) / 86_400_000) + 1;
    const timezone = this.timezone();
    const billing = await this.billing();
    const rows = await inSlices(this.read(addDays(q.from, -length), q.to));
    const names = await inSlices(this.names(rows));
    return inSlices(buildReport(rows, q, timezone, names, billing));
  }

  /** The CSV export, in parts. */
  async csv(q: UsageQuery): Promise<string[]> {
    const rows = await inSlices(this.read(q.from, q.to));
    return inSlices(toCsv(rows, q, await inSlices(this.names(rows))));
  }

  async sessionUsage(sessionId: string): Promise<SessionUsage> {
    const prices = this.settings().prices;
    const rows = this.turns(eq(usageLedger.sessionId, sessionId));
    rows.sort((a, b) => a.ts.localeCompare(b.ts));
    const session = this.opts.db
      .select({ provider: sessions.provider, model: sessions.model })
      .from(sessions)
      .where(eq(sessions.id, sessionId))
      .get();
    const provider = rows[0]?.provider ?? session?.provider;
    const billing = provider ? ((await this.billing())[provider] ?? "unknown") : "unknown";
    return {
      sessionId,
      totals: totalsOf(rows),
      billing,
      turns: rows.map((r) => ({
        turnId: r.turnId,
        inputTokens: r.inputTokens,
        outputTokens: r.outputTokens,
        cacheReadTokens: r.cacheReadTokens,
        cacheWriteTokens: r.cacheWriteTokens,
        reasoningTokens: r.reasoningTokens,
        costUsd: r.costUsd,
        costSource: r.costSource,
        ...(r.unpriced ? { unpriced: true } : {}),
      })),
      // Display only: what each subagent cost, for its card (§7.3); never part of the totals.
      subagents: session ? subagentCosts(this.opts.db, sessionId, session, prices) : [],
    };
  }

  /** Every subagent run of a session, for the list in Session details (§7.3). */
  sessionSubagents(sessionId: string): SessionSubagents {
    const session = this.opts.db
      .select({ id: sessions.id })
      .from(sessions)
      .where(eq(sessions.id, sessionId))
      .get();
    if (!session) throw notFound("No such session", "session_not_found");
    return { sessionId, subagents: sessionSubagents(this.opts.db, sessionId) };
  }

  async projectSpend(projectId: string): Promise<ProjectSpend> {
    const today = this.today();
    const first = addDays(today, -13);
    const monthStart = periodStart("monthly", today);
    const from = [monthStart, first].sort()[0] ?? first;
    const rows = await inSlices(this.read(from, today, projectId));
    const byDay = new Map<string, number>();
    const byModel = new Map<string, number>();
    for (const r of rows) {
      byDay.set(r.day, (byDay.get(r.day) ?? 0) + r.costUsd);
      byModel.set(r.model, (byModel.get(r.model) ?? 0) + r.costUsd);
    }
    const since = (day: string) =>
      round([...byDay].reduce((sum, [d, usd]) => (d >= day ? sum + usd : sum), 0));
    const topModel = [...byModel.entries()].sort((a, b) => b[1] - a[1])[0]?.[0] ?? null;
    const billing = await this.billing();
    return {
      projectId,
      todayUsd: since(today),
      last7Usd: since(addDays(today, -6)),
      monthUsd: since(monthStart),
      estimated: rows.some((r) => r.costSource !== "reported"),
      dailyUsd: Array.from({ length: 14 }, (_, i) => round(byDay.get(addDays(first, i)) ?? 0)),
      topModel,
      budgets: (await this.watch.loadStatuses()).filter((b) => b.budget.projectId === projectId),
      billing: Object.fromEntries(
        [...new Set(rows.map((r) => r.provider))].map((p) => [p, billing[p] ?? "unknown"]),
      ),
    };
  }

  /**
   * Spend (USD) and tokens since a local day, for a project or everything, optionally only of
   * some sessions (factory limits): `which` picks them from those that spent something, so the
   * read follows the day and not every session there ever was.
   */
  spendSince(
    day: string,
    projectId?: string,
    which?: (sessionIds: string[]) => ReadonlySet<string>,
  ): { usd: number; tokens: number } {
    const rows = this.rows(day, this.today(), projectId);
    const counted = which?.([...new Set(rows.map((r) => r.sessionId))]);
    const t = totalsOf(counted ? rows.filter((r) => counted.has(r.sessionId)) : rows);
    // CodeHarden: a session can have cost compute before it reported any tokens.
    const sessionIds = which;
    return {
      usd: t.costUsd + hardenComputeUsd(this.opts.db, { fromDay: day, projectId, sessionIds }),
      tokens: t.inputTokens + t.outputTokens + t.cacheReadTokens + t.cacheWriteTokens,
    };
  }

  /**
   * Priced ledger turns of these sessions, all time (a factory item's cost): indexed by the
   * ledger's primary key, read in chunks so no query has too many parameters.
   */
  turnsOf(sessionIds: ReadonlySet<string>): PricedRow[] {
    const ids = [...sessionIds];
    const rows: PricedRow[] = [];
    for (let i = 0; i < ids.length; i += SESSION_CHUNK) {
      const chunk = ids.slice(i, i + SESSION_CHUNK);
      rows.push(...this.turns(inArray(usageLedger.sessionId, chunk)));
    }
    return rows;
  }

  /** How each provider is paid for (login detection), for "API-equivalent" figures. */
  providerBilling(): Promise<Record<string, BillingMode>> {
    return this.billing();
  }

  /** The latest reading of every provider's rate-limit windows (the factory's availability). */
  rateLimitWindows(): RateLimitWindow[] {
    const now = this.now();
    return this.opts.db
      .select()
      .from(rateLimitWindows)
      .all()
      .map((r) => toWindow(r, now))
      .sort((a, b) => a.provider.localeCompare(b.provider) || a.windowId.localeCompare(b.windowId));
  }

  async limits(): Promise<RateLimitsResponse> {
    return {
      windows: this.rateLimitWindows(),
      warnPercent: this.settings().rateLimitWarnPercent,
      billing: await this.billing(),
    };
  }

  async budgets(): Promise<BudgetsResponse> {
    return { budgets: await this.watch.loadStatuses() };
  }

  /** Raise inbox items for budgets and rate-limit windows that crossed their thresholds. */
  checkAlerts(): Promise<InboxItem[]> {
    return this.watch.check();
  }

  // ---------------------------------------------------------------- internals

  /** What sandboxes cost a budget since `start` (CodeHarden). */
  private computeSince(start: string, b: UsageBudget): number {
    return hardenComputeUsd(this.opts.db, { fromDay: start, projectId: b.projectId });
  }

  /** `read` at once, for a day or so. */
  private rows(from: string, to: string, projectId?: string): PricedRow[] {
    return atOnce(this.read(from, to, projectId));
  }

  /**
   * What was used on the local days `from` to `to`, by one project or all: a row per turn, or a
   * row per day for a turn that ran past midnight (`DayShares`).
   *
   * The ledger is read in pages, in the order of the turns' last reports. A turn that reports
   * meanwhile moves to the end of that order: it may be read twice, and then counts as it was
   * read last.
   */
  private *read(from: string, to: string, projectId?: string): Job<PricedRow[]> {
    const timezone = this.timezone();
    const { prices } = this.settings();
    const began = new Date(this.now()).toISOString();
    const start = dayStart(from, timezone).toISOString();
    const end = dayStart(addDays(to, 1), timezone).toISOString();
    const out: PricedRow[] = [];
    /** The ledger row each of them came from, and where the last reading of a row begins. */
    const origin: number[] = [];
    const latest = new Map<number, number>();
    for (const page of this.pages(start, end, projectId)) {
      yield;
      for (const { updatedAt, rowid, ...row } of page) {
        if (updatedAt >= began) latest.set(rowid, out.length);
        if (dayOf(row.ts, timezone) === dayOf(updatedAt, timezone)) {
          out.push(priceRow(row, prices, timezone));
          origin.push(rowid);
          continue;
        }
        for (const share of this.shares.split(row, updatedAt, prices, timezone)) {
          if (share.day < from || share.day > to) continue;
          out.push(share);
          origin.push(rowid);
        }
        yield;
      }
    }
    if (latest.size === 0) return out;
    return out.filter((_, i) => i >= (latest.get(origin[i] as number) ?? 0));
  }

  /** The turns that began before `end` and last reported at `start` or later, in that order. */
  private *pages(start: string, end: string, projectId?: string): Generator<Page> {
    const { updatedAt, ts } = usageLedger;
    const rowid = sql<number>`${usageLedger}.rowid`;
    let after = { updatedAt: start, ts: "", rowid: 0 };
    for (let from = Date.parse(start); ; from += WINDOW_MS) {
      const isLast = from + WINDOW_MS > this.now();
      const until = new Date(from + WINDOW_MS).toISOString();
      for (;;) {
        const page = this.opts.db
          .select({ ...LEDGER_COLUMNS, rowid })
          .from(usageLedger)
          .where(
            and(
              sql`(${updatedAt}, ${ts}, ${rowid}) > (${after.updatedAt}, ${after.ts}, ${after.rowid})`,
              isLast ? undefined : lt(updatedAt, until),
              // The `+` keeps SQLite on the index by last report: the others hold every earlier
              // turn too.
              sql`+${ts} < ${end}`,
              projectId ? sql`+${usageLedger.projectId} = ${projectId}` : undefined,
            ),
          )
          .orderBy(updatedAt, ts, rowid)
          .limit(PAGE)
          .all();
        after = page.at(-1) ?? after;
        yield page;
        if (page.length < PAGE) break;
      }
      if (isLast) return;
    }
  }

  /** Whole turns with their cost, however many days they took. */
  private turns(where: SQL | undefined): PricedRow[] {
    const { prices } = this.settings();
    const timezone = this.timezone();
    const rows = this.opts.db.select(LEDGER_COLUMNS).from(usageLedger).where(where).all();
    return rows.map(({ updatedAt: _, ...row }) => priceRow(row, prices, timezone));
  }

  /** What a report calls the projects, automations and sessions of its rows. */
  private *names(rows: PricedRow[]): Job<ReportNames> {
    const db = this.opts.db;
    const projectNames = new Map(
      db
        .select({ id: projects.id, name: projects.name })
        .from(projects)
        .all()
        .map((p) => [p.id, p.name]),
    );
    const automationNames = new Map(
      db
        .select({ id: automations.id, name: automations.name })
        .from(automations)
        .all()
        .map((a) => [a.id, a.name]),
    );
    const seen = new Set<string>();
    yield* each(rows, (r) => seen.add(r.sessionId));
    const ids = [...seen];
    const info = new Map<string, { title: string; pr: GitHubPrRef | null }>();
    const merged = new Set<string>();
    for (let i = 0; i < ids.length; i += SESSION_CHUNK) {
      const chunk = ids.slice(i, i + SESSION_CHUNK);
      const { id, title, purpose, pr } = sessions;
      for (const s of db
        .select({ id, title, purpose, pr })
        .from(sessions)
        .where(inArray(id, chunk))
        .all()) {
        info.set(s.id, { title: s.title ?? s.purpose, pr: s.pr ?? null });
        if (s.pr?.state === "merged") merged.add(s.id);
      }
      yield;
      // PR state synced from GitHub wins when the session row has not caught up yet.
      const { sessionId, number, url, title: prTitle } = githubPrs;
      for (const r of db
        .select({ sessionId, number, url, title: prTitle })
        .from(githubPrs)
        .where(and(inArray(sessionId, chunk), eq(githubPrs.state, "merged")))
        .all()) {
        if (!r.sessionId) continue;
        merged.add(r.sessionId);
        const known = info.get(r.sessionId);
        // Count the PR by its number even when the session never recorded it.
        if (known && !known.pr) {
          known.pr = { number: r.number, url: r.url, state: "merged", title: r.title };
        }
      }
      yield;
    }
    return {
      project: (id) => projectNames.get(id) ?? null,
      automation: (id) => automationNames.get(id) ?? null,
      session: (id) => info.get(id) ?? null,
      merged: (id) => merged.has(id),
    };
  }

  private async billing(): Promise<Record<string, BillingMode>> {
    try {
      return (await this.opts.billing?.()) ?? {};
    } catch {
      return {};
    }
  }

  private now(): number {
    return this.opts.now?.() ?? Date.now();
  }
}

const { threadId: _threadId, ...LEDGER_COLUMNS } = getTableColumns(usageLedger);

/** Ledger rows with when their turns last reported. */
type Page = (LedgerRow & { updatedAt: string; rowid: number })[];

/** Sessions per query. */
const SESSION_CHUNK = 500;
/** Ledger rows per query of a longer read, and the time their last reports span at most. */
const PAGE = 500;
const WINDOW_MS = 31 * 86_400_000;

/** A day's share of a turn can be negative (`DayShares`), what a project spent can't. */
function round(n: number): number {
  return Math.max(0, Math.round(n * 1e6) / 1e6);
}
