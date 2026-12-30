import type { Usage } from "@codeden/contracts";
import { str } from "../util/text";
import { CallUsage } from "./call-usage";
import { addUsage, hasTokens, modelsUsage, turnDelta } from "./usage";

type Raw = Record<string, unknown>;

/** A turn's usage so far, to report as `usage.updated` (each report replaces the last one). */
export interface TurnReport {
  turnId: string;
  usage: Usage;
}

/** Where Claude Code's running totals stand; `total` is undefined while that isn't known. */
interface Base {
  total: Usage | undefined;
  /** False when `total` holds responses whose cost was never reported. */
  costKnown: boolean;
}

interface Turn {
  id: string;
  /** The running totals this turn's share is the growth from. */
  base: Base;
  /** What the turn used that this growth doesn't hold (normally nothing). */
  kept: Usage;
  /** The turn's usage as of its latest `result`, or as it ended. */
  settled: Usage;
  /** The running totals of its latest `result`. */
  total?: Usage;
  /** It ended without its `result`, which may still come (a stop Claude confirms late). */
  open?: boolean;
  /** The report last given out, as JSON, so an unchanged one isn't repeated. */
  sent?: string;
}

/** The main thread, among the threads that stream (a subagent's is its tool use id). */
export const MAIN_THREAD = "";

const ZERO: Base = { total: {}, costKnown: true };
/** A report that takes a turn's figures back to nothing (one without counts would be ignored). */
const NOTHING = { inputTokens: 0, outputTokens: 0, cachedInputTokens: 0, cacheWriteTokens: 0 };

/**
 * What each root turn used, counted while it runs (§12.6). Two sources, never added up:
 *
 * - **Responses** (`noteFrame`, `noteStream`), subagents' included, by message id. They are what
 *   a turn shows until its `result`, and what it keeps when none comes. Their cost isn't known,
 *   so they are reported as `uncosted`, by model.
 * - **The running totals** each `result` carries for the whole process: every turn, subagents
 *   and calls Claude Code never shows (a compaction's). A turn's share is their growth since it
 *   began, and it replaces the responses counted so far.
 *
 * Every response belongs to one side only: once a total covers it, a late frame of it counts for
 * nothing. A turn that ends without a `result` keeps its responses, and they move into the base
 * of the next turn, whose total holds them as well. Their share of that total's cost isn't
 * known, so the next turn's cost is left out and estimated.
 *
 * A resumed or forked conversation goes on from the totals its transcript saved, so the first
 * `result` of a new process may hold every earlier turn. Its base is unknown until Claude Code
 * says where its totals start (`noteTotals`). If it never does, the first turn is reported from
 * its responses alone.
 *
 * Background subagents can work on after their turn ended. Claude Code counts those responses in
 * the next turn's total. Until there is a next turn they show on the last one, then they move.
 */
export class ClaudeTurnUsage {
  /** Responses that no running total covers yet, and that no ended turn has kept. */
  private readonly live = new CallUsage();
  /** Message ids of the others: counted for good. */
  private readonly covered = new Set<string>();
  /** The base of the next turn. */
  private next: Base = ZERO;
  /** No response finished in this process yet, so its totals still stand at their start. */
  private atStart = true;
  private turn: Turn | undefined;
  private last: Turn | undefined;
  /** The message each thread is streaming. */
  private readonly streaming = new Map<string, string>();

  /** A new Claude Code process. `resumed`: it goes on with an earlier conversation. */
  startQuery(resumed: boolean): void {
    this.restart(resumed ? { total: undefined, costKnown: true } : ZERO);
  }

  /**
   * The conversation was cleared (`conversation_reset`), which starts the running totals over.
   * They are asked for again (`noteTotals`) rather than taken to be zero, so nothing is lost or
   * counted twice when they weren't, or when it happens in the middle of a turn.
   */
  noteReset(): void {
    this.restart({ total: undefined, costKnown: true });
  }

  /** The running totals no longer go on from the last ones: keep what was counted by them. */
  private restart(base: Base): void {
    const { turn, last } = this;
    if (turn) {
      turn.kept = turn.settled = this.figure(turn);
      turn.base = base;
      turn.total = undefined;
    } else if (last) {
      // What background subagents did after the last turn is in no total from here on.
      last.settled = this.figure(last);
    }
    if (last) last.open = false;
    this.cover();
    this.streaming.clear();
    this.next = base;
    this.atStart = true;
  }

  /** A resumed process or cleared conversation whose running totals aren't known to start anywhere. */
  get needsTotals(): boolean {
    return this.atStart && (this.turn?.base ?? this.next).total === undefined;
  }

  /**
   * The process's running totals as it answered a usage request: where a resumed one starts, if
   * no response finished before the answer came. `loaded` is false for an answer that may be
   * from before the conversation was loaded, which proves nothing when it is empty.
   */
  noteTotals(total: Usage, loaded: boolean): void {
    if (!this.needsTotals || (!loaded && !hasTokens(total))) return;
    this.next = { total, costKnown: true };
    if (this.turn) this.turn.base = this.next;
  }

  /** A turn began. */
  beginTurn(turnId: string): TurnReport[] {
    const { last } = this;
    this.turn = { id: turnId, base: this.next, kept: {}, settled: {} };
    // Background work since the last turn will be in this one's total: move it over.
    const shown = last?.sent !== undefined && this.live.size > 0;
    const moved = shown ? this.report(last, { ...NOTHING, ...last.settled }) : [];
    return moved.length > 0 ? [...moved, ...this.flush()] : [];
  }

  /** One `assistant` message, of the main thread or (`subagent`) of a subagent. */
  noteFrame(message: Raw, subagent: boolean): void {
    const id = str(message, "id");
    if (!id || this.covered.has(id)) return;
    this.live.addFrame(message);
    if (subagent) this.atStart = false;
  }

  /**
   * One streamed event of a thread: `message_start` brings a response's input counts and
   * `message_delta` its final ones. Returns true when the response has finished.
   */
  noteStream(thread: string, event: Raw): boolean {
    if (event.type === "message_start") {
      const message = (event.message ?? {}) as Raw;
      const id = str(message, "id");
      if (id) this.streaming.set(thread, id);
      this.noteFrame(message, thread !== MAIN_THREAD);
    } else if (event.type === "message_delta") {
      const id = this.streaming.get(thread);
      if (id) this.noteFrame({ id, usage: event.usage }, thread !== MAIN_THREAD);
      this.atStart = false;
    } else if (event.type === "message_stop") {
      this.streaming.delete(thread);
      return true;
    }
    return false;
  }

  /** The final counts of subagents' responses, from a transcript. */
  noteTranscript(messages: readonly unknown[]): void {
    this.live.addKnown(messages);
  }

  /** The running turn's usage (between turns, the last one's), if it changed. */
  flush(): TurnReport[] {
    const turn = this.turn ?? this.last;
    if (!turn || this.live.size === 0) return [];
    return this.report(turn, this.figure(turn));
  }

  /**
   * A `result` with its running totals: they replace what was counted. Nothing when it belongs
   * to no turn, or when it carries no figures (a crash can end a turn with zeroed totals).
   */
  settle(total: Usage): TurnReport[] {
    const turn = this.turn ?? (this.last?.open ? this.last : undefined);
    if (!turn) return [];
    const { base } = turn;
    const counted = this.live.size > 0 || (base.total && hasTokens(base.total));
    if (!hasTokens(total) && counted) return [];
    if (!base.total) {
      // Where the totals started isn't known: the responses are all that is sure to be new.
      turn.settled = turn.kept = this.figure(turn);
      turn.base = { total, costKnown: true };
    } else {
      const { costUsd, ...tokens } = turnDelta(total, base.total);
      const models = this.live.summary();
      const own = base.costKnown
        ? { ...tokens, ...(costUsd !== undefined ? { costUsd } : {}) }
        : { ...tokens, ...(models ? { uncosted: models } : {}) };
      turn.settled = addUsage(turn.kept, own);
    }
    turn.total = total;
    turn.open = false;
    this.atStart = false;
    this.cover();
    if (turn !== this.turn) this.next = { total, costKnown: true };
    return hasTokens(turn.settled) || base.total ? this.report(turn, turn.settled, true) : [];
  }

  /** The running turn ended (after a last `flush()`), with or without its `result`. */
  endTurn(): void {
    const turn = this.turn;
    if (!turn) return;
    const rest = this.live.summary();
    if (turn.total) this.next = { total: turn.total, costKnown: true };
    if (rest && this.next.total) {
      this.next = { total: addUsage(this.next.total, modelsUsage(rest)), costKnown: false };
    }
    this.last = { ...turn, settled: this.figure(turn), open: !turn.total || rest !== undefined };
    this.turn = undefined;
    this.cover();
  }

  // ---------------------------------------------------------------- internals

  /** What a turn used: as settled, plus the responses since. */
  private figure(turn: Turn): Usage {
    const models = this.live.summary();
    return models ? addUsage(turn.settled, modelsUsage(models)) : turn.settled;
  }

  private cover(): void {
    for (const id of this.live.ids()) this.covered.add(id);
    this.live.clear();
  }

  private report(turn: Turn, usage: Usage, always = false): TurnReport[] {
    const json = JSON.stringify(usage);
    if (!always && json === turn.sent) return [];
    turn.sent = json;
    return [{ turnId: turn.id, usage }];
  }
}
