import type { BudgetStatus, ModelPrice, RateLimitWindow, UsageBudget } from "@codeden/contracts";
import { describe, expect, it } from "vitest";
import {
  budgetAlerts,
  budgetStatus,
  periodStart,
  rateLimitAlerts,
  toWindow,
  windowLabel,
} from "../src/services/usage/alerts";
import { BUNDLED_PRICES, costOf, findPrice, priceTokens } from "../src/services/usage/prices";

const price = (provider: string, model: string, input = 1, output = 2): ModelPrice => ({
  provider,
  model,
  inputPerMTok: input,
  outputPerMTok: output,
  cacheReadPerMTok: 0.1,
  cacheWritePerMTok: 1.25,
  asOf: "2026-12-01",
});

const tokens = (input: number, output = 0, cacheRead = 0, cacheWrite = 0) => ({
  inputTokens: input,
  outputTokens: output,
  cacheReadTokens: cacheRead,
  cacheWriteTokens: cacheWrite,
  reasoningTokens: 0,
});

describe("findPrice", () => {
  it("finds a bundled model by its exact id, ignoring case, spaces and a context suffix", () => {
    expect(findPrice("claude", "claude-opus-5-5")?.label).toBe("Opus 5.5");
    expect(findPrice("claude", "  Claude-Opus-5-5 ")?.label).toBe("Opus 5.5");
    expect(findPrice("claude", "claude-opus-5-5[1m]")?.label).toBe("Opus 5.5");
    expect(findPrice("claude", "opus")?.label).toBe("Opus (latest)");
  });

  it("prices a dated snapshot as the longest entry it starts with at a dash", () => {
    // `claude-opus-4-1-…` must take Opus 4.1's price, not the cheaper-looking Opus 4 prefix.
    expect(findPrice("claude", "claude-opus-4-1-20250805")?.label).toBe("Opus 4.1");
    expect(findPrice("claude", "claude-opus-4-20250514")?.label).toBe("Opus 4");
    expect(findPrice("claude", "claude-sonnet-4-5-20250929")?.label).toBe("Sonnet 4.5");
    expect(findPrice("codex", "gpt-5.1-codex-mini-2026")?.label).toBe("GPT-5.1 Codex mini");
  });

  it("never matches a prefix that isn't followed by a dash", () => {
    // Not Opus 4's entry: an unknown version takes the family's newest price, without its label.
    const unknown = findPrice("claude", "claude-opus-40");
    expect(unknown?.model).not.toBe("claude-opus-4");
    expect(unknown?.label).toBeUndefined();
    expect(findPrice("codex", "gpt-5x")).toBeNull();
  });

  it("looks only in the asked provider's table", () => {
    expect(findPrice("codex", "claude-opus-5-5")).toBeNull();
    expect(findPrice("claude", "gpt-5")).toBeNull();
    expect(findPrice("cursor", "opus")).toBeNull();
  });

  it("lets user overrides win, exact and by prefix, over the bundled table", () => {
    const exact = price("claude", "claude-opus-5-5", 99, 99);
    expect(findPrice("claude", "claude-opus-5-5", [exact])).toBe(exact);
    // An override's prefix match is taken before the bundled table is read at all.
    const broad = price("claude", "claude-opus", 7, 7);
    expect(findPrice("claude", "claude-opus-5-5", [broad])).toBe(broad);
    // Another provider's override changes nothing.
    expect(findPrice("claude", "claude-opus-5-5", [price("codex", "claude-opus-5-5")])?.label).toBe(
      "Opus 5.5",
    );
    // A model only the user priced.
    const custom = price("opencode", "my-model");
    expect(findPrice("opencode", "my-model-v2", [custom])).toBe(custom);
  });

  it("prices `<vendor>/<model>` ids from the vendor's table, overrides included", () => {
    expect(findPrice("opencode", "anthropic/claude-opus-5-5")?.label).toBe("Opus 5.5");
    expect(findPrice("opencode", "Anthropic/claude-haiku-4-5-20251001")?.label).toBe("Haiku 4.5");
    expect(findPrice("opencode", "openai/gpt-5.4-mini")?.label).toBe("GPT-5.4 mini");
    const override = price("claude", "claude-opus-5-5", 50, 50);
    expect(findPrice("opencode", "anthropic/claude-opus-5-5", [override])).toBe(override);
    // The provider's own price for the full id comes first.
    const own = price("opencode", "anthropic/claude-opus-5-5", 3, 3);
    expect(findPrice("opencode", "anthropic/claude-opus-5-5", [own])).toBe(own);
  });

  it("is null for unknown vendors, a vendor that is the provider itself, and a leading slash", () => {
    expect(findPrice("opencode", "mistral/large")).toBeNull();
    expect(findPrice("claude", "anthropic/unknown")).toBeNull();
    expect(findPrice("opencode", "/claude-opus-5-5")).toBeNull();
    expect(findPrice("opencode", "")).toBeNull();
  });

  it("bundles one price per provider and model, every rate non-negative", () => {
    const keys = BUNDLED_PRICES.map((p) => `${p.provider}:${p.model}`);
    expect(new Set(keys).size).toBe(keys.length);
    for (const p of BUNDLED_PRICES) {
      expect(
        Math.min(p.inputPerMTok, p.outputPerMTok, p.cacheReadPerMTok, p.cacheWritePerMTok),
      ).toBeGreaterThanOrEqual(0);
    }
  });
});

describe("priceTokens and costOf", () => {
  it("adds every token kind at its own rate per million", () => {
    const p = price("claude", "m", 4, 20);
    // 1M input at $4 + 0.5M output at $20 + 2M cache reads at $0.10 + 0.2M writes at $1.25.
    expect(priceTokens(tokens(1_000_000, 500_000, 2_000_000, 200_000), p)).toBeCloseTo(14.45, 9);
    expect(priceTokens(tokens(0), p)).toBe(0);
  });

  it("rounds to a billionth of a dollar, so tiny turns don't vanish", () => {
    const p = price("claude", "m", 0.1, 0.5);
    expect(priceTokens(tokens(1), p)).toBe(1e-7);
    expect(priceTokens(tokens(3, 3), p)).toBe(1.8e-6);
  });

  it("uses the provider's reported cost first, even zero, then an estimate, else unpriced", () => {
    const row = { ...tokens(1_000_000), provider: "claude", model: "claude-opus-5-5" };
    expect(costOf({ ...row, reportedCostUsd: 1.23 })).toEqual({
      costUsd: 1.23,
      costSource: "reported",
      unpriced: false,
    });
    expect(costOf({ ...row, reportedCostUsd: 0 })).toEqual({
      costUsd: 0,
      costSource: "reported",
      unpriced: false,
    });
    expect(costOf({ ...row, reportedCostUsd: null })).toEqual({
      costUsd: 4,
      costSource: "estimated",
      unpriced: false,
    });
    expect(
      costOf({ ...row, reportedCostUsd: null }, [price("claude", "claude-opus-5-5", 10)]),
    ).toEqual({ costUsd: 10, costSource: "estimated", unpriced: false });
    expect(costOf({ ...row, model: "nobody-knows", reportedCostUsd: null })).toEqual({
      costUsd: 0,
      costSource: "unpriced",
      unpriced: true,
    });
  });
});

const budget = (over: Partial<UsageBudget> = {}): UsageBudget => ({
  id: "b1",
  projectId: null,
  period: "daily",
  limitUsd: 10,
  warnAtPercent: 80,
  enabled: true,
  ...over,
});

describe("budgets", () => {
  it("starts a daily period today and a monthly one on the first", () => {
    expect(periodStart("daily", "2026-12-17")).toBe("2026-12-17");
    expect(periodStart("monthly", "2026-12-17")).toBe("2026-12-01");
    expect(periodStart("monthly", "2026-01-01")).toBe("2026-01-01");
  });

  it("is ok below the warning share, warning from it, exceeded from the limit", () => {
    expect(budgetStatus(budget(), 7.99, "2026-12-17").state).toBe("ok");
    expect(budgetStatus(budget(), 8, "2026-12-17").state).toBe("warning");
    expect(budgetStatus(budget(), 9.999, "2026-12-17").state).toBe("warning");
    expect(budgetStatus(budget(), 10, "2026-12-17").state).toBe("exceeded");
    expect(budgetStatus(budget(), 25, "2026-12-17")).toMatchObject({
      state: "exceeded",
      percent: 250,
      periodStart: "2026-12-17",
    });
  });

  it("decides the state on the exact share, not the rounded one shown", () => {
    // 79.96% shows as 80.0 but has not reached the 80% warning yet.
    const s = budgetStatus(budget(), 7.996, "2026-12-17");
    expect(s.percent).toBe(80);
    expect(s.state).toBe("ok");
  });

  it("with the warning at 100%, warns only once the limit is passed", () => {
    const b = budget({ warnAtPercent: 100 });
    expect(budgetStatus(b, 9.99, "d").state).toBe("ok");
    expect(budgetStatus(b, 10, "d").state).toBe("exceeded");
  });

  it("rounds spend to a millionth", () => {
    expect(budgetStatus(budget(), 1.23456789, "d").spentUsd).toBe(1.234568);
  });
});

describe("budgetAlerts", () => {
  const status = (b: UsageBudget, spent: number, start = "2026-12-17"): BudgetStatus =>
    budgetStatus(b, spent, start);
  const names = (id: string) => (id === "p1" ? "Shop" : "?");

  it("raises nothing for ok or disabled budgets", () => {
    expect(budgetAlerts([status(budget(), 1)], names, "2026-12-17")).toEqual([]);
    expect(budgetAlerts([status(budget({ enabled: false }), 50)], names, "2026-12-17")).toEqual([]);
  });

  it("raises a normal warning and a high exceeded alert, with ids per budget, period and level", () => {
    const [warn] = budgetAlerts([status(budget(), 8.5)], names, "2026-12-17");
    expect(warn).toEqual({
      id: "inbox:usage:budget:b1:2026-12-17:warning",
      title: "Daily budget at 85%: All projects spent $8.50 of $10.00",
      body: "Spend reached the 80% warning level for this period.",
      priority: "normal",
      projectId: null,
    });
    const monthly = budget({ id: "b2", period: "monthly", projectId: "p1", limitUsd: 100 });
    const [over] = budgetAlerts([status(monthly, 120.5, "2026-12-01")], names, "2026-12-17");
    expect(over).toMatchObject({
      id: "inbox:usage:budget:b2:2026-12-01:exceeded",
      title: "Monthly budget exceeded: Shop spent $120.50 of $100.00",
      priority: "high",
      projectId: "p1",
    });
  });

  it("gives the next period's alert a new id, so it is raised again", () => {
    const a = budgetAlerts([status(budget(), 9, "2026-12-17")], names, "2026-12-17")[0]?.id;
    const b = budgetAlerts([status(budget(), 9, "2026-12-18")], names, "2026-12-18")[0]?.id;
    expect(a).not.toBe(b);
  });

  it("floors the shown percentage, never claiming a share not reached", () => {
    const [warn] = budgetAlerts([status(budget(), 8.99)], names, "2026-12-17");
    expect(warn?.title).toContain("at 89%");
  });
});

describe("rate-limit windows", () => {
  it("names known, hour/day and per-model weekly windows, and leaves others as they are", () => {
    expect(windowLabel("5h")).toBe("5-hour window");
    expect(windowLabel("weekly-opus")).toBe("Weekly (Opus)");
    expect(windowLabel("12h")).toBe("12-hour window");
    expect(windowLabel("7d")).toBe("7-day window");
    expect(windowLabel("weekly-haiku-fast")).toBe("Weekly (Haiku fast)");
    expect(windowLabel("monthly")).toBe("monthly");
    expect(windowLabel("5m")).toBe("5m");
  });

  const row = {
    provider: "claude",
    windowId: "5h",
    status: "warning" as const,
    usedPercent: 90,
    resetsAt: "2026-12-17T15:00:00.000Z",
    observedAt: "2026-12-17T12:00:00.000Z",
  };

  it("marks a window stale once its reset time has passed, not before", () => {
    const reset = Date.parse(row.resetsAt);
    expect(toWindow(row, reset - 1).stale).toBe(false);
    expect(toWindow(row, reset).stale).toBe(true);
    expect(toWindow({ ...row, resetsAt: null }, reset + 1e9).stale).toBe(false);
  });

  it("dates the percentage by its own reading, falling back to the status's for old rows", () => {
    const at = "2026-12-17T11:00:00.000Z";
    expect(toWindow({ ...row, usedPercentAt: at }, 0).usedPercentAt).toBe(at);
    expect(toWindow(row, 0).usedPercentAt).toBe(row.observedAt);
    expect(toWindow({ ...row, usedPercent: null, usedPercentAt: at }, 0).usedPercentAt).toBeNull();
  });

  const win = (over: Partial<RateLimitWindow>): RateLimitWindow => ({
    ...toWindow(row, 0),
    ...over,
  });

  it("warns at the threshold, says limited at 100% or when the provider says so", () => {
    expect(rateLimitAlerts([win({ usedPercent: 84.9 })], 85)).toEqual([]);
    const [warn] = rateLimitAlerts([win({ usedPercent: 85 })], 85);
    expect(warn).toMatchObject({
      id: "inbox:usage:limit:claude:5h:2026-12-17T15:00:00.000Z:warning",
      title: "Claude 5-hour window at 85%",
      priority: "normal",
      projectId: null,
    });
    expect(warn?.body).toContain("Thu, 17 Dec 2026 15:00:00 GMT");
    expect(rateLimitAlerts([win({ usedPercent: 100 })], 85)[0]).toMatchObject({
      title: "Claude 5-hour window limit reached",
      priority: "high",
    });
    // Claude often reports only the status: limited with no percentage still alerts.
    const [limited] = rateLimitAlerts(
      [win({ provider: "antigravity", status: "limited", usedPercent: null, resetsAt: null })],
      85,
    );
    expect(limited).toMatchObject({
      id: "inbox:usage:limit:antigravity:5h:unknown:limited",
      title: "Antigravity CLI 5-hour window limit reached",
    });
    expect(limited?.body).not.toContain("It resets");
  });

  it("stays quiet for stale windows and for a warning status without a percentage", () => {
    expect(rateLimitAlerts([win({ usedPercent: 100, stale: true })], 85)).toEqual([]);
    expect(rateLimitAlerts([win({ usedPercent: null })], 85)).toEqual([]);
  });
});
