import type { Role, SubagentModelUsage, UsageSource } from "@codeden/contracts";
import { index, integer, primaryKey, real, sqliteTable, text } from "drizzle-orm/sqlite-core";

/**
 * Usage ledger (§12.6): one row per turn holding that turn's own usage (never a running
 * total), written in the same transaction as the `usage.updated` event that reports it.
 * Who and what the work was for is copied from the session at write time, so reports never
 * depend on later changes to the session or project. Costs are not stored except where the
 * provider reported one: estimates are priced at query time from the current price table.
 *
 * A turn is one row however long it runs. Which day each part of it counts on is worked out from
 * its reports in the event log when a report or a limit asks (`usage/day-shares.ts`).
 */
export const usageLedger = sqliteTable(
  "usage_ledger",
  {
    sessionId: text("session_id").notNull(),
    turnId: text("turn_id").notNull(),
    threadId: text("thread_id").notNull(),
    projectId: text("project_id"),
    provider: text("provider").notNull(),
    model: text("model").notNull(),
    role: text("role").$type<Role>().notNull(),
    source: text("source").$type<UsageSource>().notNull(),
    automationId: text("automation_id"),
    inputTokens: integer("input_tokens").notNull().default(0),
    outputTokens: integer("output_tokens").notNull().default(0),
    cacheReadTokens: integer("cache_read_tokens").notNull().default(0),
    cacheWriteTokens: integer("cache_write_tokens").notNull().default(0),
    reasoningTokens: integer("reasoning_tokens").notNull().default(0),
    /** USD the provider reported for this turn; null when it reports none. */
    reportedCostUsd: real("reported_cost_usd"),
    /** The tokens `reportedCostUsd` doesn't cover, by model (`Usage.uncosted`), while there are any. */
    uncosted: text("uncosted", { mode: "json" }).$type<SubagentModelUsage[]>(),
    /** When the turn first reported usage, and when it last did. */
    ts: text("ts").notNull(),
    updatedAt: text("updated_at").notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.sessionId, t.turnId] }),
    index("usage_ledger_ts").on(t.ts),
    index("usage_ledger_project_ts").on(t.projectId, t.ts),
    // The turns that used something in a range of time, however early they began.
    index("usage_ledger_updated").on(t.updatedAt, t.ts),
  ],
);

/** Latest reading of each provider rate-limit window (Claude 5-hour/weekly, Codex snapshots). */
export const rateLimitWindows = sqliteTable(
  "rate_limit_windows",
  {
    provider: text("provider").notNull(),
    windowId: text("window_id").notNull(),
    status: text("status").$type<"ok" | "warning" | "limited">().notNull(),
    /** Latest percentage read in the current window (a later status-only reading keeps it). */
    usedPercent: real("used_percent"),
    /** When `usedPercent` was read. */
    usedPercentAt: text("used_percent_at"),
    resetsAt: text("resets_at"),
    observedAt: text("observed_at").notNull(),
    /** Session whose provider reported it. */
    sessionId: text("session_id"),
  },
  (t) => [primaryKey({ columns: [t.provider, t.windowId] })],
);
