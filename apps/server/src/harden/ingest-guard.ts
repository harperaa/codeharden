import { isDeepStrictEqual } from "node:util";
import type { AgentEvent, Item, RunnerEvent, Usage } from "@codeden/contracts";
import type { ProjectionReader } from "../events/reducer/types";
import { hasTokenCounts } from "../events/reducer/usage";

/**
 * Why a runner that isn't trusted (every runner but the home runner) may not write this event
 * into its own session, or `null` when it may: it speaks only for what is still open there.
 * Called from upstream's `untrustedEventRefusal` (`events/ingest.ts`) after the routing check,
 * inside the same transaction and with the same projection reader, so an event refused here is
 * acknowledged and never stored, exactly like a misrouted one.
 *
 * A session's finished history stays as it was recorded:
 * - a turn that ended is not started or ended again;
 * - an item that finished is not changed, except a finished subagent card sent again with
 *   corrected figures (`stats`) and nothing else;
 * - an item stays in the turn it was first stored in;
 * - a turn that ended gets no new items;
 * - a finished turn's usage never goes down.
 * What is open still goes through: a running turn, an item in progress (a background subagent's
 * card finishes after its turn ended), and a later, higher usage report for a turn that ended.
 */
export function hardenFinishedHistoryRefusal(
  reader: ProjectionReader,
  sessionId: string,
  event: RunnerEvent,
): string | null {
  return event.kind === "agent" ? agentEventRefusal(reader, sessionId, event.event) : null;
}

function agentEventRefusal(
  reader: ProjectionReader,
  sessionId: string,
  event: AgentEvent,
): string | null {
  const ended = (turnId: string) => {
    const status = reader.getTurn(sessionId, turnId)?.status;
    return status !== undefined && status !== "running" ? `turn ${turnId} already ended` : null;
  };
  switch (event.type) {
    case "turn.started":
    case "turn.completed":
    case "turn.failed":
    case "turn.interrupted":
      return ended(event.turnId);
    case "item.started":
    case "item.updated":
    case "item.completed":
    case "item.delta": {
      const itemId = event.type === "item.delta" ? event.itemId : event.item.id;
      const stored = reader.getItem(sessionId, itemId);
      if (!stored) return ended(event.turnId);
      if (stored.turnId !== event.turnId) return `item ${itemId} belongs to turn ${stored.turnId}`;
      if (stored.item.status === "in_progress") return null;
      if (event.type !== "item.delta" && onlyStatsChanged(stored.item, event.item)) return null;
      return `item ${itemId} already finished`;
    }
    case "usage.updated": {
      if (!event.turnId || !hasTokenCounts(event.usage)) return null;
      const turn = reader.getTurn(sessionId, event.turnId);
      if (!turn?.usage || turn.status === "running") return null;
      return lowersUsage(turn.usage, event.usage)
        ? `usage of turn ${event.turnId} can't go down`
        : null;
    }
    default:
      return null;
  }
}

/** A finished subagent card sent again with corrected figures (`stats`) and nothing else. */
function onlyStatsChanged(stored: Item, next: Item): boolean {
  if (stored.kind !== "subagent" || next.kind !== "subagent") return false;
  const { stats: _before, ...before } = stored;
  const { stats: _after, ...after } = next;
  return isDeepStrictEqual(before, after);
}

/**
 * The usage fields that add up across turns: the same list as the reducer's own
 * (`events/reducer/usage.ts`); `harden-ingest-guard.test.ts` checks every one.
 */
const ADDITIVE = [
  "inputTokens",
  "outputTokens",
  "cachedInputTokens",
  "cacheWriteTokens",
  "reasoningTokens",
  "costUsd",
] as const;

/** True when `next` reports less than `previous` for any field that adds up (absent counts as 0). */
export function lowersUsage(previous: Usage, next: Usage): boolean {
  return ADDITIVE.some((field) => (next[field] ?? 0) < (previous[field] ?? 0));
}
