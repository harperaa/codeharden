import type { AgentEvent, Usage } from "@codeden/contracts";
import { str } from "../util/text";
import { ClaudeTurnUsage, MAIN_THREAD, type TurnReport } from "./turn-usage";
import { contextTokensFromMessageUsage, usageFromRateLimit, usageFromResult } from "./usage";

type Raw = Record<string, unknown>;

export interface UsageReporterOptions {
  rootThreadId: string;
  emit: (event: AgentEvent) => void;
  /** A subagent's response finished (`parent_tool_use_id` of its messages). */
  onSubagentResponse: (toolUseId: string) => void;
}

/**
 * Emits `usage.updated` for a session's root turns from Claude Code's messages: once per
 * finished model response while a turn runs, and with the provider's own figures when it ends
 * (`ClaudeTurnUsage`), each with how full the context is.
 */
export class ClaudeUsageReporter {
  private readonly turns = new ClaudeTurnUsage();
  /** Tokens in the main thread's context, from its latest response or compaction. */
  private contextTokens: number | undefined;

  constructor(private readonly opts: UsageReporterOptions) {}

  /** A Claude Code process starts for this session. `resumed`: with an earlier conversation. */
  queryStarted(resumed: boolean): void {
    this.turns.startQuery(resumed);
  }

  /** True while a resumed process hasn't said where its running totals start. */
  get needsTotals(): boolean {
    return this.turns.needsTotals;
  }

  /** The process's running totals, when it was asked (`ClaudeTurnUsage.noteTotals`). */
  noteTotals(total: Usage, loaded: boolean): void {
    this.turns.noteTotals(total, loaded);
  }

  turnStarted(turnId: string): void {
    this.report(this.turns.beginTurn(turnId));
  }

  /** Without a `result` (a stop, a crash), the turn keeps the responses counted until now. */
  turnEnding(): void {
    this.report(this.turns.flush());
    this.turns.endTurn();
  }

  onStreamEvent(msg: Raw): void {
    const thread = str(msg, "parent_tool_use_id") || MAIN_THREAD;
    if (this.turns.noteStream(thread, (msg.event ?? {}) as Raw)) this.responseFinished(thread);
  }

  onAssistant(msg: Raw): void {
    const message = (msg.message ?? {}) as Raw;
    const subagent = Boolean(msg.parent_tool_use_id);
    if (!subagent)
      this.contextTokens = contextTokensFromMessageUsage(message.usage) ?? this.contextTokens;
    this.turns.noteFrame(message, subagent);
  }

  /** Tool results: a subagent's responses don't stream, so these tell that one has finished. */
  onToolResults(msg: Raw): void {
    this.responseFinished(str(msg, "parent_tool_use_id") || MAIN_THREAD);
  }

  /** A subagent ended. */
  onSubagentEnded(): void {
    this.report(this.turns.flush());
  }

  /**
   * A subagent's transcript, with its responses' final counts. While it works, its next response
   * reports them; `ended` reports them now.
   */
  onTranscript(transcript: readonly unknown[], ended: boolean): void {
    this.turns.noteTranscript(transcript);
    if (ended) this.report(this.turns.flush());
  }

  /**
   * A `result` carries running totals for the whole process: the turn's own share replaces what
   * was counted. One that comes after a stop's deadline still settles that turn.
   */
  onResult(msg: Raw): void {
    this.report(this.turns.settle(usageFromResult(msg, this.contextTokens)));
  }

  /** The conversation was compacted; `tokens` is the context left, when reported. */
  onCompacted(tokens: unknown): void {
    if (typeof tokens === "number" && Number.isInteger(tokens) && tokens >= 0)
      this.contextTokens = tokens;
  }

  /** The conversation was cleared (`conversation_reset`). */
  onReset(): void {
    this.turns.noteReset();
  }

  /** Rate limits, on their own. `turnId`: the running turn, if any. */
  onRateLimit(msg: Raw, turnId: string | undefined): void {
    const usage = usageFromRateLimit(msg);
    if (!usage) return;
    this.opts.emit({ type: "usage.updated", threadId: this.opts.rootThreadId, turnId, usage });
  }

  private responseFinished(thread: string): void {
    this.report(this.turns.flush());
    if (thread !== MAIN_THREAD) this.opts.onSubagentResponse(thread);
  }

  private report(reports: TurnReport[]): void {
    const { contextTokens } = this;
    for (const { turnId, usage } of reports) {
      this.opts.emit({
        type: "usage.updated",
        threadId: this.opts.rootThreadId,
        turnId,
        usage: { ...usage, ...(contextTokens === undefined ? {} : { contextTokens }) },
      });
    }
  }
}
