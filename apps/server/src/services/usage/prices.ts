import type { CostSource, ModelPrice, SubagentModelUsage, TokenCounts } from "@codeden/contracts";

const ANTHROPIC = "https://platform.claude.com/docs/en/about-claude/pricing";
const OPENAI = "https://developers.openai.com/api/docs/pricing";
const AS_OF = "2026-11-26";

type Row = [
  model: string,
  label: string,
  input: number,
  output: number,
  read: number,
  write: number,
];

type Rates = [input: number, output: number, read: number, write: number];

/** Claude bills cache writes kept for an hour at twice the input rate. */
const CLAUDE_1H_WRITE = 2;

/** Haiku 5.5 charges five times as much for calls with a prompt over 100,000 tokens. */
const HAIKU_5_5_LARGE: Rates = [0.5, 2.5, 0.05, 0.625];
/** Claude models with a rate of their own for large prompts. */
const CLAUDE_LARGE: Record<string, Rates> = {
  "claude-haiku-5-5": HAIKU_5_5_LARGE,
  haiku: HAIKU_5_5_LARGE,
};

function rates([input, output, read, write]: Rates, write1h?: number) {
  return {
    inputPerMTok: input,
    outputPerMTok: output,
    cacheReadPerMTok: read,
    cacheWritePerMTok: write,
    ...(write1h ? { cacheWrite1hPerMTok: input * write1h } : {}),
  };
}

function table(
  provider: string,
  sourceUrl: string,
  rows: Row[],
  extra: { write1h?: number; large?: Record<string, Rates> } = {},
): ModelPrice[] {
  const { write1h, large = {} } = extra;
  return rows.map(([model, label, ...row]) => ({
    provider,
    model,
    label,
    ...rates(row, write1h),
    ...(large[model] ? { largePrompt: rates(large[model], write1h) } : {}),
    asOf: AS_OF,
    sourceUrl,
  }));
}

/**
 * Bundled list prices in USD per million tokens, checked on `AS_OF` against the providers'
 * pricing pages. Cache writes are the 5-minute rate for Claude (with the rate for an hour's
 * beside it), and the default 30-minute rate (1.25× input) for OpenAI's GPT-5.6 and later;
 * OpenAI's earlier models have no write rate, and `priceTokens` bills their writes as input.
 * Haiku 5.5 is the only model whose rates depend on the size of the prompt (`CLAUDE_LARGE`).
 * Users can override or add models in the usage settings.
 */
export const BUNDLED_PRICES: ModelPrice[] = [
  ...table(
    "claude",
    ANTHROPIC,
    [
      ["claude-fable-5-2", "Fable 5.2", 8, 40, 0.2, 10],
      ["claude-fable-5-1", "Fable 5.1", 10, 50, 0.25, 12.5],
      ["claude-fable-5", "Fable 5", 10, 50, 1, 12.5],
      ["claude-opus-5-6", "Opus 5.6", 4, 20, 0.2, 5],
      ["claude-opus-5-5", "Opus 5.5", 4, 20, 0.2, 5],
      ["claude-opus-5", "Opus 5", 5, 25, 0.5, 6.25],
      ["claude-opus-4-8", "Opus 4.8", 5, 25, 0.5, 6.25],
      ["claude-opus-4-7", "Opus 4.7", 5, 25, 0.5, 6.25],
      ["claude-opus-4-6", "Opus 4.6", 5, 25, 0.5, 6.25],
      ["claude-opus-4-5", "Opus 4.5", 5, 25, 0.5, 6.25],
      ["claude-opus-4-1", "Opus 4.1", 15, 75, 1.5, 18.75],
      ["claude-opus-4", "Opus 4", 15, 75, 1.5, 18.75],
      ["claude-sonnet-5-6", "Sonnet 5.6", 2, 10, 0.1, 2.5],
      ["claude-sonnet-5-5", "Sonnet 5.5", 2, 10, 0.1, 2.5],
      ["claude-sonnet-5", "Sonnet 5", 2, 10, 0.2, 2.5],
      ["claude-sonnet-4-6", "Sonnet 4.6", 3, 15, 0.3, 3.75],
      ["claude-sonnet-4-5", "Sonnet 4.5", 3, 15, 0.3, 3.75],
      ["claude-haiku-5-5", "Haiku 5.5", 0.1, 0.5, 0.01, 0.125],
      ["claude-haiku-4-5", "Haiku 4.5", 1, 5, 0.1, 1.25],
      // Claude Code aliases, which resolve to the newest model of each family.
      ["fable", "Fable (latest)", 8, 40, 0.2, 10],
      ["opus", "Opus (latest)", 4, 20, 0.2, 5],
      ["sonnet", "Sonnet (latest)", 2, 10, 0.1, 2.5],
      ["haiku", "Haiku (latest)", 0.1, 0.5, 0.01, 0.125],
    ],
    { write1h: CLAUDE_1H_WRITE, large: CLAUDE_LARGE },
  ),
  ...table("codex", OPENAI, [
    ["gpt-6.2-astra", "GPT-6.2 Astra", 8, 40, 0.4, 10],
    ["gpt-6.2-sol", "GPT-6.2 Sol", 2, 10, 0.1, 2.5],
    ["gpt-6.1-sol", "GPT-6.1 Sol", 2, 10, 0.1, 2.5],
    ["gpt-6.1-terra", "GPT-6.1 Terra", 1, 5, 0.05, 1.25],
    ["gpt-6-sol", "GPT-6 Sol", 2, 10, 0.2, 2.5],
    ["gpt-6-astra", "GPT-6 Astra", 10, 50, 1, 12.5],
    ["gpt-6-luna", "GPT-6 Luna", 0.1, 0.5, 0.01, 0.125],
    ["gpt-5.6-sol", "GPT-5.6 Sol", 4, 20, 0.4, 5],
    ["gpt-5.6-terra", "GPT-5.6 Terra", 2, 12, 0.2, 2.5],
    ["gpt-5.6-luna", "GPT-5.6 Luna", 0.2, 1.2, 0.02, 0.25],
    ["gpt-5.5", "GPT-5.5", 5, 30, 0.5, 0],
    ["gpt-5.4", "GPT-5.4", 2.5, 15, 0.25, 0],
    ["gpt-5.4-mini", "GPT-5.4 mini", 0.75, 4.5, 0.075, 0],
    ["gpt-5.3-codex", "GPT-5.3 Codex", 1.75, 14, 0.175, 0],
    ["gpt-5.2-codex", "GPT-5.2 Codex", 1.75, 14, 0.175, 0],
    ["gpt-5.2", "GPT-5.2", 1.75, 14, 0.175, 0],
    ["gpt-5.1-codex-max", "GPT-5.1 Codex Max", 1.25, 10, 0.125, 0],
    ["gpt-5.1-codex-mini", "GPT-5.1 Codex mini", 0.25, 2, 0.025, 0],
    ["gpt-5.1-codex", "GPT-5.1 Codex", 1.25, 10, 0.125, 0],
    ["gpt-5.1", "GPT-5.1", 1.25, 10, 0.125, 0],
    ["gpt-5-codex", "GPT-5 Codex", 1.25, 10, 0.125, 0],
    ["gpt-5-mini", "GPT-5 mini", 0.25, 2, 0.025, 0],
    ["gpt-5", "GPT-5", 1.25, 10, 0.125, 0],
    ["o3", "o3", 2, 8, 0.5, 0],
    ["o4-mini", "o4-mini", 1.1, 4.4, 0.275, 0],
  ]),
];

/** Model ids as providers report them can carry a context suffix, e.g. `claude-opus-5[1m]`. */
function normalizeModel(model: string): string {
  return model
    .trim()
    .toLowerCase()
    .replace(/\[[^\]]*\]$/, "");
}

/**
 * Model vendors whose `<vendor>/<model>` ids (OpenCode's form, e.g. `anthropic/claude-opus-5-5`)
 * are priced from another provider's bundled table: the same models at the same list prices.
 */
const VENDOR_TABLES: Record<string, string> = { anthropic: "claude", openai: "codex" };

/**
 * True when a price entry covers an id that starts with it at a `-` boundary: a dated snapshot
 * (`claude-sonnet-4-5-20250929`) or a named variant. Not another version of the model: after an
 * entry that ends in a version, one or two digits are the next part of it (`claude-opus-5` is
 * not `claude-opus-5-7`), while a date has at least four.
 */
function covers(key: string, id: string): boolean {
  if (!id.startsWith(`${key}-`)) return false;
  return !(/\d$/.test(key) && /^\d{1,2}(?!\d)/.test(id.slice(key.length + 1)));
}

/** An id without its versions and dates: `claude-opus` for `claude-opus-5-7`, `gpt-sol`. */
const familyOf = (id: string) =>
  id
    .split("-")
    .filter((part) => !/^[\d.]+$/.test(part))
    .join("-");

const versionOf = (id: string) => (id.match(/\d+/g) ?? []).map(Number);

function newer(a: string, b: string): boolean {
  const [x, y] = [versionOf(a), versionOf(b)];
  for (let i = 0; i < Math.max(x.length, y.length); i++) {
    if ((x[i] ?? 0) !== (y[i] ?? 0)) return (x[i] ?? 0) > (y[i] ?? 0);
  }
  return false;
}

/**
 * The stand-in for a version of a known model family that no entry covers, such as one that came
 * out after this table: the price of the newest version it has. It is a guess, but without it
 * the model's work would count as $0 and never reach a limit in USD. Without the label, so
 * nothing calls the model by the other's name.
 */
function familyPrice(provider: string, id: string, overrides: ModelPrice[]): ModelPrice | null {
  const family = familyOf(id);
  if (family === id) return null;
  let newest: ModelPrice | undefined;
  for (const p of BUNDLED_PRICES) {
    if (p.provider !== provider || familyOf(p.model) !== family) continue;
    if (!newest || newer(p.model, newest.model)) newest = p;
  }
  if (!newest) return null;
  const { label: _other, ...price } = findPrice(provider, newest.model, overrides) ?? newest;
  return price;
}

/**
 * The price for a model: user overrides first, then the bundled table; within each, an exact
 * id match, else the longest entry that covers the id (`covers`). A `<vendor>/<model>` id with no
 * price of its own falls back to the vendor's table (`anthropic/` -> Claude, `openai/` ->
 * Codex), and an unknown version of a known family to that family's newest (`familyPrice`). Null
 * when nothing matches.
 */
export function findPrice(
  provider: string,
  model: string,
  overrides: ModelPrice[] = [],
): ModelPrice | null {
  const id = normalizeModel(model);
  for (const list of [overrides, BUNDLED_PRICES]) {
    const candidates = list.filter((p) => p.provider === provider);
    const exact = candidates.find((p) => normalizeModel(p.model) === id);
    if (exact) return exact;
    let best: ModelPrice | null = null;
    for (const p of candidates) {
      const key = normalizeModel(p.model);
      if (covers(key, id) && key.length > normalizeModel(best?.model ?? "").length) best = p;
    }
    if (best) return best;
  }
  const slash = model.indexOf("/");
  const vendor = slash > 0 ? VENDOR_TABLES[model.slice(0, slash).toLowerCase()] : undefined;
  if (vendor && vendor !== provider) return findPrice(vendor, model.slice(slash + 1), overrides);
  return familyPrice(provider, id, overrides);
}

/** Token counts to price: the billed categories, and what is known of how they came about. */
type PricedTokens = Omit<TokenCounts, "reasoningTokens"> &
  Pick<SubagentModelUsage, "cacheWrite1hTokens" | "largePrompts">;

/**
 * USD for token counts at a price. Cache writes are billed at least as input: a model with no
 * cache-write rate (0, as for OpenAI's models before GPT-5.6) prices them at its input rate.
 * Writes kept for an hour take their own rate where the price has one, and so do the calls with
 * a large prompt; tokens whose calls aren't known take the ordinary rates.
 */
export function priceTokens(tokens: PricedTokens, price: ModelPrice): number {
  const { largePrompts: large } = tokens;
  if (!large || !price.largePrompt) return usd9(usdOf(tokens, price));
  const rest = {
    inputTokens: tokens.inputTokens - large.inputTokens,
    outputTokens: tokens.outputTokens - large.outputTokens,
    cacheReadTokens: tokens.cacheReadTokens - large.cacheReadTokens,
    cacheWriteTokens: tokens.cacheWriteTokens - large.cacheWriteTokens,
    cacheWrite1hTokens: (tokens.cacheWrite1hTokens ?? 0) - (large.cacheWrite1hTokens ?? 0),
  };
  return usd9(usdOf(rest, price) + usdOf(large, price.largePrompt));
}

function usdOf(tokens: PricedTokens, price: NonNullable<ModelPrice["largePrompt"]>): number {
  const write = price.cacheWritePerMTok > 0 ? price.cacheWritePerMTok : price.inputPerMTok;
  const long = Math.min(tokens.cacheWrite1hTokens ?? 0, tokens.cacheWriteTokens);
  return (
    (tokens.inputTokens * price.inputPerMTok +
      tokens.outputTokens * price.outputPerMTok +
      tokens.cacheReadTokens * price.cacheReadPerMTok +
      (tokens.cacheWriteTokens - long) * write +
      long * (price.cacheWrite1hPerMTok ?? write)) /
    1_000_000
  );
}

const usd9 = (usd: number) => Math.round(usd * 1e9) / 1e9;

/** What `costOf` prices: a ledger row, or a model's part of one or of a subagent run. */
export interface CostRow extends PricedTokens {
  provider: string;
  model: string;
  reportedCostUsd: number | null;
  /** The tokens `reportedCostUsd` doesn't cover, by model (`Usage.uncosted`). */
  uncosted?: SubagentModelUsage[] | null;
}

export interface Cost {
  costUsd: number;
  costSource: CostSource;
  /** Some of the tokens have no price and no reported cost, so `costUsd` leaves them out. */
  unpriced: boolean;
}

/**
 * The cost a ledger row is reported with: the provider's figure, else an estimate. A turn whose
 * provider hasn't reported all of its cost yet (it runs, or it was stopped) is the figure so far
 * plus an estimate of the rest, each model at its own price.
 */
export function costOf(row: CostRow, overrides: ModelPrice[] = []): Cost {
  if (row.uncosted?.length) return costOfParts(row, row.uncosted, overrides);
  if (row.reportedCostUsd !== null)
    return { costUsd: row.reportedCostUsd, costSource: "reported", unpriced: false };
  const price = findPrice(row.provider, row.model, overrides);
  if (price) return { costUsd: priceTokens(row, price), costSource: "estimated", unpriced: false };
  const used = row.inputTokens + row.outputTokens + row.cacheReadTokens + row.cacheWriteTokens;
  return { costUsd: 0, costSource: "unpriced", unpriced: used > 0 };
}

function costOfParts(row: CostRow, uncosted: SubagentModelUsage[], overrides: ModelPrice[]): Cost {
  const { provider } = row;
  const parts = uncosted.map((u) =>
    costOf(
      {
        ...u,
        provider,
        model: u.model ?? row.model,
        reportedCostUsd: u.costUsd ?? null,
      },
      overrides,
    ),
  );
  // Without a reported cost, tokens no part names are the session's model's.
  const rest = (field: "inputTokens" | "outputTokens" | "cacheReadTokens" | "cacheWriteTokens") =>
    Math.max(0, row[field] - uncosted.reduce((sum, u) => sum + u[field], 0));
  const covered = {
    inputTokens: rest("inputTokens"),
    outputTokens: rest("outputTokens"),
    cacheReadTokens: rest("cacheReadTokens"),
    cacheWriteTokens: rest("cacheWriteTokens"),
  };
  if (row.reportedCostUsd !== null || Object.values(covered).some((n) => n > 0)) {
    parts.push(
      costOf(
        { ...covered, provider, model: row.model, reportedCostUsd: row.reportedCostUsd },
        overrides,
      ),
    );
  }
  return {
    costUsd: usd9(parts.reduce((sum, p) => sum + p.costUsd, 0)),
    costSource: parts.every((p) => p.costSource === "unpriced") ? "unpriced" : "estimated",
    unpriced: parts.some((p) => p.unpriced),
  };
}
