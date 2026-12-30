import type { SubagentModelUsage, Usage } from "@codeden/contracts";
import { count, num, str, unixToIso } from "../util/text";

type Raw = Record<string, unknown>;

interface ModelUsageEntry {
  inputTokens?: number;
  outputTokens?: number;
  cacheReadInputTokens?: number;
  cacheCreationInputTokens?: number;
  thinkingTokens?: number;
  contextWindow?: number;
}

/**
 * Usage from a `result` message. `modelUsage` and `total_cost_usd` are cumulative for the whole
 * query (all turns, subagents included), so this reports session totals.
 */
export function usageFromResult(result: unknown, contextTokens: number | undefined): Usage {
  const modelUsage = ((result as { modelUsage?: Record<string, ModelUsageEntry> }).modelUsage ??
    {}) as Record<string, ModelUsageEntry>;
  let input = 0;
  let output = 0;
  let cacheRead = 0;
  let cacheWrite = 0;
  let thinking = 0;
  let contextWindow: number | undefined;
  for (const entry of Object.values(modelUsage)) {
    input += entry.inputTokens ?? 0;
    output += entry.outputTokens ?? 0;
    cacheRead += entry.cacheReadInputTokens ?? 0;
    cacheWrite += entry.cacheCreationInputTokens ?? 0;
    thinking += entry.thinkingTokens ?? 0;
    if (entry.contextWindow && entry.contextWindow > (contextWindow ?? 0)) {
      contextWindow = entry.contextWindow;
    }
  }
  const usage: Usage = {
    inputTokens: count(input),
    outputTokens: count(output),
    cachedInputTokens: count(cacheRead),
    cacheWriteTokens: count(cacheWrite),
    reasoningTokens: thinking > 0 ? count(thinking) : undefined,
    contextTokens: count(contextTokens),
    contextWindow: contextWindow && contextWindow > 0 ? Math.round(contextWindow) : undefined,
    costUsd: num(result, "total_cost_usd"),
  };
  return stripUndefined(usage);
}

/** Fields that add up. */
export const ADDITIVE = [
  "inputTokens",
  "outputTokens",
  "cachedInputTokens",
  "cacheWriteTokens",
  "reasoningTokens",
  "costUsd",
] as const;

/**
 * One turn's own usage from two running totals of the same query: `total` now minus
 * `baseline` (the total when the turn began; none for the first turn of a process). Fields
 * are clamped at zero, since a running total can dip slightly (compaction). Context size and
 * window are kept from `total`. Pure.
 */
export function turnDelta(total: Usage, baseline: Usage | undefined): Usage {
  const out: Usage = { ...total };
  for (const field of ADDITIVE) {
    const now = total[field];
    if (now === undefined) continue;
    const diff = Math.max(0, now - (baseline?.[field] ?? 0));
    out[field] = field === "costUsd" ? Math.round(diff * 1e9) / 1e9 : Math.round(diff);
  }
  return out;
}

/** True when a report has any tokens or cost (not only zeros or a context size). */
export function hasTokens(usage: Usage): boolean {
  return ADDITIVE.some((field) => (usage[field] ?? 0) > 0);
}

/** Two parts of the same turn's usage as one; the context size is the later part's. Pure. */
export function addUsage(a: Usage, b: Usage): Usage {
  if (Object.keys(a).length === 0) return b;
  const out: Usage = { ...a, ...b };
  for (const field of ADDITIVE) {
    if (a[field] === undefined && b[field] === undefined) continue;
    const sum = (a[field] ?? 0) + (b[field] ?? 0);
    out[field] = field === "costUsd" ? Math.round(sum * 1e9) / 1e9 : sum;
  }
  const uncosted = mergeModels([...(a.uncosted ?? []), ...(b.uncosted ?? [])]);
  return uncosted.length > 0 ? { ...out, uncosted } : out;
}

/** Tokens by model as a usage report: nothing of it has a cost yet. Pure. */
export function modelsUsage(models: SubagentModelUsage[]): Usage {
  const sum = (field: "inputTokens" | "outputTokens" | "cacheReadTokens" | "cacheWriteTokens") =>
    models.reduce((total, m) => total + m[field], 0);
  const reasoning = models.reduce((total, m) => total + (m.reasoningTokens ?? 0), 0);
  return {
    inputTokens: sum("inputTokens"),
    outputTokens: sum("outputTokens"),
    cachedInputTokens: sum("cacheReadTokens"),
    cacheWriteTokens: sum("cacheWriteTokens"),
    ...(reasoning > 0 ? { reasoningTokens: reasoning } : {}),
    uncosted: models,
  };
}

/** One entry per model, in the order they first appear. */
function mergeModels(models: SubagentModelUsage[]): SubagentModelUsage[] {
  const byModel = new Map<string, SubagentModelUsage>();
  for (const m of models) {
    const sum = byModel.get(m.model ?? "");
    if (!sum) {
      byModel.set(m.model ?? "", m);
      continue;
    }
    const { largePrompts: a } = sum;
    const { largePrompts: b } = m;
    const large = a && b ? addTokens(a, b) : (a ?? b);
    const reasoning = (sum.reasoningTokens ?? 0) + (m.reasoningTokens ?? 0);
    byModel.set(m.model ?? "", {
      ...(m.model ? { model: m.model } : {}),
      ...addTokens(sum, m),
      ...(reasoning > 0 ? { reasoningTokens: reasoning } : {}),
      ...(large ? { largePrompts: large } : {}),
    });
  }
  return [...byModel.values()];
}

type Billed = NonNullable<SubagentModelUsage["largePrompts"]>;

function addTokens(a: Billed, b: Billed): Billed {
  const hour = (a.cacheWrite1hTokens ?? 0) + (b.cacheWrite1hTokens ?? 0);
  return {
    inputTokens: a.inputTokens + b.inputTokens,
    outputTokens: a.outputTokens + b.outputTokens,
    cacheReadTokens: a.cacheReadTokens + b.cacheReadTokens,
    cacheWriteTokens: a.cacheWriteTokens + b.cacheWriteTokens,
    ...(hour > 0 ? { cacheWrite1hTokens: hour } : {}),
  };
}

/** Tokens occupying the context window, from an assistant message's `usage`. */
export function contextTokensFromMessageUsage(usage: unknown): number | undefined {
  if (!usage || typeof usage !== "object") return undefined;
  const u = usage as Record<string, unknown>;
  const total =
    (count(u.input_tokens) ?? 0) +
    (count(u.cache_read_input_tokens) ?? 0) +
    (count(u.cache_creation_input_tokens) ?? 0);
  return total > 0 ? total : undefined;
}

const WINDOW_IDS: Record<string, string> = {
  five_hour: "5h",
  seven_day: "weekly",
  seven_day_opus: "weekly-opus",
  seven_day_sonnet: "weekly-sonnet",
};

type RateLimit = NonNullable<Usage["rateLimits"]>[number];

/**
 * Usage carrying the rate-limit state from a `rate_limit_event`. The SDK sends the status and
 * reset time; `utilization` comes only now and then (as a 0–1 fraction or a 0–100 percentage),
 * so most windows here have no `usedPercent` and the plan usage read fills it in.
 */
export function usageFromRateLimit(event: unknown): Usage | undefined {
  const info = (event as { rate_limit_info?: unknown }).rate_limit_info;
  if (!info || typeof info !== "object") return undefined;
  const type = str(info, "rateLimitType") ?? "unknown";
  const rawStatus = str(info, "status");
  const status =
    rawStatus === "rejected" ? "limited" : rawStatus === "allowed_warning" ? "warning" : "ok";
  const utilization = num(info, "utilization");
  const usedPercent =
    utilization === undefined
      ? undefined
      : Math.min(100, Math.max(0, utilization <= 1 ? utilization * 100 : utilization));
  const resetsAt = toMinute(unixToIso(num(info, "resetsAt")));
  return {
    rateLimits: [
      stripUndefined({ id: WINDOW_IDS[type] ?? type, status, usedPercent, resetsAt }) as RateLimit,
    ],
  };
}

/**
 * The process's running totals from the SDK's plan usage answer (its `session` part, the same
 * figures a `result` carries); undefined when it has none.
 */
export function totalsFromPlanUsage(response: unknown): Usage | undefined {
  const session = (response as { session?: Raw } | undefined)?.session;
  if (!session || typeof session !== "object" || !session.model_usage) return undefined;
  return usageFromResult(
    { modelUsage: session.model_usage, total_cost_usd: session.total_cost_usd },
    undefined,
  );
}

/**
 * Rate-limit windows from the SDK's plan usage answer (the data behind Claude Code's `/usage`):
 * the 5-hour, weekly and per-model weekly windows of a subscription login, each with its
 * utilization (0–100) and reset time. Windows without a figure are left out, since the answer
 * has no status of its own. Undefined when plan limits do not apply (API key, cloud providers)
 * or nothing usable came back.
 */
export function usageFromPlanUsage(response: unknown): Usage | undefined {
  if (!response || typeof response !== "object") return undefined;
  const r = response as { rate_limits_available?: unknown; rate_limits?: unknown };
  if (r.rate_limits_available !== true || !r.rate_limits || typeof r.rate_limits !== "object") {
    return undefined;
  }
  const limits = r.rate_limits as Record<string, unknown>;
  const windows = new Map<string, RateLimit>();
  const add = (id: string, entry: unknown) => {
    const usedPercent = num(entry, "utilization");
    if (usedPercent === undefined || windows.has(id)) return;
    const percent = Math.min(100, Math.max(0, usedPercent));
    const resetsAt = toMinute(str(entry, "resets_at"));
    windows.set(
      id,
      stripUndefined({
        id,
        status: percent >= 100 ? "limited" : "ok",
        usedPercent: percent,
        resetsAt,
      }) as RateLimit,
    );
  };
  for (const [key, id] of Object.entries(WINDOW_IDS)) add(id, limits[key]);
  // Weekly windows for other models, named by the server ("Haiku" -> `weekly-haiku`).
  if (Array.isArray(limits.model_scoped)) {
    for (const entry of limits.model_scoped) {
      const slug = str(entry, "display_name")
        ?.toLowerCase()
        .replace(/[^a-z0-9]+/g, "-")
        .replace(/^-|-$/g, "");
      if (slug) add(`weekly-${slug}`, entry);
    }
  }
  return windows.size > 0 ? { rateLimits: [...windows.values()] } : undefined;
}

/**
 * A reset time as an ISO timestamp in the `Z` form the contracts take, rounded to the minute.
 * Claude's events report whole seconds and its plan usage fractions of a second
 * (`17:59:59.943` for an `18:00` reset); rounding gives one window one reset time from either
 * source.
 */
function toMinute(value: string | undefined): string | undefined {
  if (!value) return undefined;
  const ms = Date.parse(value);
  return Number.isNaN(ms) ? undefined : new Date(Math.round(ms / 60_000) * 60_000).toISOString();
}

function stripUndefined<T extends object>(value: T): T {
  return Object.fromEntries(Object.entries(value).filter(([, v]) => v !== undefined)) as T;
}
