import type { ItemOf, ItemStatus, SessionSubagent } from "@codeden/contracts";
import type { ItemEntry, TranscriptState } from "./reducer";

/** How a subagent run stands, for its card and the session's list (§7.3). */
export type SubagentState = "running" | "finished" | "failed" | "stopped";

/**
 * The state of a run from its item. `interrupted`: its own last turn was cut off, so an item
 * still `in_progress` never got its end and isn't running.
 */
export function subagentState(status: ItemStatus, interrupted: boolean): SubagentState {
  switch (status) {
    case "in_progress":
      return interrupted ? "stopped" : "running";
    case "completed":
      return "finished";
    case "failed":
      return "failed";
    case "declined":
    case "cancelled":
      return "stopped";
  }
}

/** Whether a loaded thread's latest turn was interrupted. */
export function threadInterrupted(t: TranscriptState | undefined, threadId: string): boolean {
  const last = t?.threads[threadId]?.turnIds.at(-1);
  return last !== undefined && t?.turns[last]?.status === "interrupted";
}

type SubagentEntry = ItemEntry & { item: ItemOf<"subagent"> };

const isSubagent = (e: ItemEntry): e is SubagentEntry => e.item.kind === "subagent";

/** The subagent items a transcript holds, in no particular order. */
export function subagentEntries(t: TranscriptState | undefined): SubagentEntry[] {
  return t ? Object.values(t.items).filter(isSubagent) : [];
}

/** Nested subagents looked through before giving up on finding the root turn. */
const MAX_DEPTH = 16;

/**
 * Whether the root turn a subagent item belongs to is loaded, and so its whole thread. A long
 * session loads only its latest root turns, but live changes to a subagent's thread are applied
 * whichever turn it started in: such a thread is in the transcript with its first part missing.
 */
export function subagentLoaded(t: TranscriptState, itemId: string): boolean {
  if (t.earlierTurns === 0) return true;
  const root = t.rootThreadId ? t.threads[t.rootThreadId] : undefined;
  let at = t.items[itemId];
  for (let depth = 0; at && root && depth < MAX_DEPTH; depth++) {
    if (at.threadId === root.id) return root.turnIds.includes(at.turnId);
    const parent: string | null | undefined = t.threads[at.threadId]?.parentItemId;
    at = parent ? t.items[parent] : undefined;
  }
  return false;
}

/** One run in the session's list. `live`: the loaded transcript holds its item. */
export interface SubagentRun extends SessionSubagent {
  state: SubagentState;
  live: boolean;
}

/**
 * The session's whole list: what the server listed, with the transcript's live items in place of
 * the server's copies and the runs that started since added. Running ones first, then the rest,
 * the newest first in both. `cutOff` holds the child threads the transcript knows as interrupted.
 */
export function mergeSubagents(
  listed: readonly SessionSubagent[],
  live: readonly SubagentEntry[],
  cutOff: ReadonlySet<string>,
): SubagentRun[] {
  const runs = new Map<string, SubagentRun>();
  for (const s of listed) {
    const interrupted = s.interrupted || cutOff.has(s.item.childThreadId);
    runs.set(s.item.id, {
      ...s,
      interrupted,
      state: subagentState(s.item.status, interrupted),
      live: false,
    });
  }
  for (const e of live) {
    const interrupted = cutOff.has(e.item.childThreadId);
    runs.set(e.item.id, {
      item: e.item,
      threadId: e.threadId,
      turnId: e.turnId,
      startedAt: e.createdAt ?? runs.get(e.item.id)?.startedAt ?? "",
      interrupted,
      state: subagentState(e.item.status, interrupted),
      live: true,
    });
  }
  const running = (r: SubagentRun) => Number(r.state === "running");
  return [...runs.values()].sort(
    (a, b) =>
      running(b) - running(a) ||
      (a.startedAt < b.startedAt ? 1 : a.startedAt > b.startedAt ? -1 : 0),
  );
}
