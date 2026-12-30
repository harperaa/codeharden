import type {
  ModelUsage,
  SDKAssistantMessage,
  SDKPartialAssistantMessage,
  SDKResultMessage,
  SDKTaskNotificationMessage,
  SDKUserMessage,
} from "@anthropic-ai/claude-agent-sdk";

/** The billed tokens of one response, as the Messages API ends up reporting them. */
export interface Tokens {
  input?: number;
  output?: number;
  read?: number;
  write?: number;
  /** Of `write`, those kept for an hour. */
  write1h?: number;
  thinking?: number;
}

type StreamEvent = SDKPartialAssistantMessage["event"];

/** USD per million tokens the stand-in bills, so its totals carry a cost like Claude Code's. */
const RATE = { input: 4, output: 20, read: 0.2, write: 5 };
export const OPUS = "claude-opus-5-5";
export const HAIKU = "claude-haiku-5-5";

export const usd = (t: Tokens) =>
  ((t.input ?? 0) * RATE.input +
    (t.output ?? 0) * RATE.output +
    (t.read ?? 0) * RATE.read +
    (t.write ?? 0) * RATE.write) /
  1_000_000;

/**
 * Claude Code's messages with the bookkeeping behind them, for usage tests. The shapes are the
 * SDK's (`SDKPartialAssistantMessage`, `SDKAssistantMessage`, `SDKResultMessage`), typed so an
 * SDK that changes them fails the typecheck:
 *
 * - a main-thread response streams `message_start` (final input counts, a token or so of
 *   output), one `assistant` frame per content block with those same early counts, then
 *   `message_delta` with the final output, and `message_stop`;
 * - a subagent's response comes as `assistant` frames alone, never with its final output;
 * - `result` carries `modelUsage` and `total_cost_usd` of the whole process, subagents and calls
 *   it never shows included, and a resumed one goes on from the totals `saved`.
 */
export class ClaudeCli {
  /** What was really used, per model: the running totals. */
  totals: Record<string, Tokens> = {};
  private n = 0;

  constructor(saved: Record<string, Tokens> = {}) {
    for (const [model, t] of Object.entries(saved)) this.spend(t, model);
  }

  /** Tokens used so far in all categories. */
  get tokens(): number {
    return Object.values(this.totals).reduce(
      (sum, t) => sum + (t.input ?? 0) + (t.output ?? 0) + (t.read ?? 0) + (t.write ?? 0),
      0,
    );
  }

  get cost(): number {
    return Object.values(this.totals).reduce((sum, t) => sum + usd(t), 0);
  }

  /** A call Claude Code makes without showing it (a compaction's summary). */
  spend(t: Tokens, model = OPUS): void {
    const sum = this.totals[model] ?? {};
    for (const key of ["input", "output", "read", "write", "write1h", "thinking"] as const) {
      const value = (sum[key] ?? 0) + (t[key] ?? 0);
      if (value > 0) sum[key] = value;
    }
    this.totals[model] = sum;
  }

  /** A main-thread response, ending in tool calls or text. */
  response(t: Tokens, opts: { id?: string; blocks?: number; model?: string } = {}): unknown[] {
    const id = opts.id ?? `msg_${++this.n}`;
    const model = opts.model ?? OPUS;
    const start = this.message(id, model, { ...t, output: 1, thinking: 0 });
    this.spend(t, model);
    return [
      this.stream({ type: "message_start", message: start } as StreamEvent),
      ...Array.from({ length: opts.blocks ?? 2 }, () => this.frame(start, null)),
      this.stream({
        type: "message_delta",
        delta: { stop_reason: "tool_use" },
        usage: {
          input_tokens: t.input ?? 0,
          cache_read_input_tokens: t.read ?? 0,
          cache_creation_input_tokens: t.write ?? 0,
          output_tokens: t.output ?? 0,
          output_tokens_details: { thinking_tokens: t.thinking ?? 0 },
        },
      } as StreamEvent),
      this.stream({ type: "message_stop" }),
    ];
  }

  /** A main-thread response that was cut off while it streamed. */
  cutOff(t: Tokens, id = `msg_${++this.n}`): unknown[] {
    this.spend(t);
    const start = this.message(id, OPUS, { ...t, output: 1 });
    return [this.stream({ type: "message_start", message: start } as StreamEvent)];
  }

  /** A subagent's response and the results of its tool calls. */
  subResponse(
    parent: string,
    t: Tokens,
    opts: { id?: string; model?: string; blocks?: number } = {},
  ): unknown[] {
    const id = opts.id ?? `msg_${++this.n}`;
    const model = opts.model ?? HAIKU;
    this.spend(t, model);
    const early = this.message(id, model, { ...t, output: 1 });
    return [
      ...Array.from({ length: opts.blocks ?? 2 }, () => this.frame(early, parent)),
      this.toolResult(`tool_${id}`, parent),
    ];
  }

  /** The transcript of a subagent, with its responses' final counts. */
  transcript(responses: { id: string; t: Tokens; model?: string }[]): unknown[] {
    return responses.flatMap(({ id, t, model = HAIKU }) => [
      { type: "assistant", message: this.message(id, model, { ...t, output: 1 }) },
      { type: "assistant", message: this.message(id, model, t) },
    ]);
  }

  /** The main thread's call that starts a subagent. */
  startSubagent(toolUseId: string, t: Tokens = { input: 1, output: 1 }): unknown[] {
    const id = `msg_${++this.n}`;
    this.spend(t);
    const message = this.message(id, OPUS, t);
    message.content = [
      {
        type: "tool_use",
        id: toolUseId,
        name: "Agent",
        input: { description: "Look around", prompt: "p" },
      },
    ] as typeof message.content;
    return [
      this.frame(message, null),
      {
        type: "system",
        subtype: "task_started",
        task_id: `run-${toolUseId}`,
        tool_use_id: toolUseId,
      },
    ];
  }

  /** A subagent moved to the background: its call answers at once. */
  background(toolUseId: string): unknown {
    return {
      ...(this.toolResult(toolUseId, null) as object),
      tool_use_result: { status: "async_launched", isAsync: true },
    };
  }

  taskDone(toolUseId: string): unknown {
    return {
      type: "system",
      subtype: "task_notification",
      task_id: `run-${toolUseId}`,
      tool_use_id: toolUseId,
      status: "completed",
      output_file: "",
      summary: "done",
    } satisfies Omit<SDKTaskNotificationMessage, "uuid" | "session_id">;
  }

  toolResult(toolUseId: string, parent: string | null): unknown {
    return {
      type: "user",
      message: {
        role: "user",
        content: [{ type: "tool_result", tool_use_id: toolUseId, content: "ok" }],
      },
      parent_tool_use_id: parent,
    } satisfies SDKUserMessage;
  }

  /** The end of a turn, with the totals as they stand. */
  result(extra: Partial<SDKResultMessage> | Record<string, unknown> = {}): unknown {
    return {
      type: "result",
      subtype: "success",
      is_error: false,
      stop_reason: "end_turn",
      total_cost_usd: this.cost,
      modelUsage: this.modelUsage(),
      ...extra,
    } satisfies Pick<SDKResultMessage, "type" | "total_cost_usd" | "modelUsage"> &
      Record<string, unknown>;
  }

  /** `result.modelUsage`, also the `session.model_usage` of a usage request's answer. */
  modelUsage(): Record<string, ModelUsage> {
    return Object.fromEntries(
      Object.entries(this.totals).map(([model, t]) => [
        model,
        {
          inputTokens: t.input ?? 0,
          outputTokens: t.output ?? 0,
          cacheReadInputTokens: t.read ?? 0,
          cacheCreationInputTokens: t.write ?? 0,
          ...(t.thinking ? { thinkingTokens: t.thinking } : {}),
          webSearchRequests: 0,
          costUSD: usd(t),
          contextWindow: 200_000,
          maxOutputTokens: 64_000,
        },
      ]),
    );
  }

  private stream(event: StreamEvent): unknown {
    return { type: "stream_event", event, parent_tool_use_id: null };
  }

  private frame(message: SDKAssistantMessage["message"], parent: string | null): unknown {
    return { type: "assistant", message, parent_tool_use_id: parent };
  }

  private message(id: string, model: string, t: Tokens): SDKAssistantMessage["message"] {
    return {
      id,
      type: "message",
      role: "assistant",
      model,
      content: [{ type: "text", text: "…" }],
      stop_reason: null,
      usage: {
        input_tokens: t.input ?? 0,
        output_tokens: t.output ?? 0,
        cache_read_input_tokens: t.read ?? 0,
        cache_creation_input_tokens: t.write ?? 0,
        cache_creation: {
          ephemeral_1h_input_tokens: t.write1h ?? 0,
          ephemeral_5m_input_tokens: (t.write ?? 0) - (t.write1h ?? 0),
        },
      },
    } as SDKAssistantMessage["message"];
  }
}
