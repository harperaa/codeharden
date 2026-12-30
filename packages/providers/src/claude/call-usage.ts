import { LARGE_PROMPT_TOKENS, type SubagentModelUsage } from "@codeden/contracts";
import { count, str } from "../util/text";

type Raw = Record<string, unknown>;

/** The billed token counts of one model call. */
interface CallTokens {
  input: number;
  output: number;
  cacheRead: number;
  cacheWrite: number;
  /** Of `cacheWrite`, the writes kept for an hour. */
  cacheWrite1h: number;
  reasoning: number;
}

interface Call extends CallTokens {
  model?: string;
}

const FIELDS = ["input", "output", "cacheRead", "cacheWrite", "cacheWrite1h", "reasoning"] as const;

/** Token counts of one call from a Messages API `usage` object; undefined when it has none. */
export function callTokens(usage: unknown): CallTokens | undefined {
  if (!usage || typeof usage !== "object") return undefined;
  const u = usage as Raw;
  const details = u.output_tokens_details as Raw | null | undefined;
  const writes = u.cache_creation as Raw | null | undefined;
  const tokens = {
    input: count(u.input_tokens) ?? 0,
    output: count(u.output_tokens) ?? 0,
    cacheRead: count(u.cache_read_input_tokens) ?? 0,
    cacheWrite: count(u.cache_creation_input_tokens) ?? 0,
    cacheWrite1h: count(writes?.ephemeral_1h_input_tokens) ?? 0,
    reasoning: count(details?.thinking_tokens) ?? 0,
  };
  return tokens.input + tokens.output + tokens.cacheRead + tokens.cacheWrite > 0
    ? tokens
    : undefined;
}

/**
 * Tokens per model across a set of model calls: one subagent's own, for its card's cost (§7.3),
 * or those a turn made since Claude last reported its totals (`ClaudeTurnUsage`). Claude streams
 * a call as several `assistant` frames sharing its message id (one per content block), each with
 * the call's usage as it stood when the call started: input and cache counts are final, output
 * is not. So calls are keyed by message id and frames of one call merge (the larger figure
 * wins). The final output count comes with the call's `message_delta` stream event on the main
 * thread; for a subagent, from its transcript (`applyTranscript`, `addKnown`).
 */
export class CallUsage {
  private readonly calls = new Map<string, Call>();

  /** The message ids of the calls. */
  ids(): Iterable<string> {
    return this.calls.keys();
  }

  get size(): number {
    return this.calls.size;
  }

  clear(): void {
    this.calls.clear();
  }

  /** Fold in what a frame (`message` of an `assistant` message) says about its call. */
  addFrame(message: Raw): void {
    const id = str(message, "id");
    const tokens = callTokens(message.usage);
    if (!id || !tokens) return;
    const prev = this.calls.get(id);
    const model = modelOf(message) ?? prev?.model;
    const next: Call = { ...(model ? { model } : {}), ...tokens };
    if (prev) for (const f of FIELDS) next[f] = Math.max(next[f], prev[f]);
    this.calls.set(id, next);
  }

  /**
   * Fold in a transcript's messages for the calls already here; others are left out (they were
   * counted elsewhere, or belong to an earlier run). Figures only grow, so reading a transcript
   * that is still being written is safe.
   */
  addKnown(messages: readonly unknown[]): void {
    for (const message of assistantMessages(messages)) {
      const id = str(message, "id");
      if (id && this.calls.has(id)) this.addFrame(message);
    }
  }

  /**
   * Take the final figures of the calls the frames showed from the subagent's transcript
   * (`getSubagentMessages`): per message id, the transcript wins. Calls only the transcript
   * holds are left out (an earlier run of a resumed subagent); calls it doesn't hold yet keep
   * their streamed figures. Returns whether anything changed.
   */
  applyTranscript(messages: readonly unknown[]): boolean {
    let changed = false;
    for (const message of assistantMessages(messages)) {
      const id = str(message, "id");
      const prev = id ? this.calls.get(id) : undefined;
      const tokens = callTokens(message.usage);
      if (!id || !prev || !tokens) continue;
      const model = modelOf(message) ?? prev.model;
      const next: Call = { ...(model ? { model } : {}), ...tokens };
      if (!sameCall(prev, next)) {
        this.calls.set(id, next);
        changed = true;
      }
    }
    return changed;
  }

  /** Tokens per model in the order the models were first used; undefined with no calls. */
  summary(): SubagentModelUsage[] | undefined {
    const byModel = new Map<string, { all: Call; large?: CallTokens }>();
    for (const call of this.calls.values()) {
      const key = call.model ?? "";
      const sum = byModel.get(key) ?? { all: { ...NO_TOKENS, model: call.model } };
      byModel.set(key, sum);
      add(sum.all, call);
      if (call.input + call.cacheRead + call.cacheWrite <= LARGE_PROMPT_TOKENS) continue;
      sum.large ??= { ...NO_TOKENS };
      add(sum.large, call);
    }
    if (byModel.size === 0) return undefined;
    return [...byModel.values()].map(({ all, large }) => ({
      ...(all.model ? { model: all.model } : {}),
      ...billed(all),
      ...(all.reasoning > 0 ? { reasoningTokens: all.reasoning } : {}),
      ...(large ? { largePrompts: billed(large) } : {}),
    }));
  }
}

const NO_TOKENS: CallTokens = {
  input: 0,
  output: 0,
  cacheRead: 0,
  cacheWrite: 0,
  cacheWrite1h: 0,
  reasoning: 0,
};

function add(sum: CallTokens, call: CallTokens): void {
  for (const f of FIELDS) sum[f] += call[f];
}

/** Token counts in the contracts' billed categories. */
function billed(t: CallTokens) {
  return {
    inputTokens: t.input,
    outputTokens: t.output,
    cacheReadTokens: t.cacheRead,
    cacheWriteTokens: t.cacheWrite,
    ...(t.cacheWrite1h > 0 ? { cacheWrite1hTokens: t.cacheWrite1h } : {}),
  };
}

/** The `message` objects of a transcript's assistant entries. */
function assistantMessages(messages: readonly unknown[]): Raw[] {
  return messages.flatMap((entry) => {
    const message = str(entry, "type") === "assistant" ? (entry as Raw).message : undefined;
    return message && typeof message === "object" ? [message as Raw] : [];
  });
}

/** The model that served a call; Claude Code marks its own placeholder replies `<synthetic>`. */
function modelOf(message: Raw): string | undefined {
  const model = str(message, "model")?.trim();
  return model && model !== "<synthetic>" ? model : undefined;
}

function sameCall(a: Call, b: Call): boolean {
  return a.model === b.model && FIELDS.every((f) => a[f] === b[f]);
}
