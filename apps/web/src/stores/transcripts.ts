import type { AgentEvent, SessionSnapshot, TranscriptMessage } from "@codeden/contracts";
import { create } from "zustand";
import { applyTranscriptMessage } from "@/lib/transcript/apply-transcript";
import { coversTranscript, leavesGap, mergeTranscripts } from "@/lib/transcript/merge";
import {
  applyAgentEvent,
  type TranscriptState,
  transcriptFromSnapshot,
} from "@/lib/transcript/reducer";
import { useConnectionStore } from "./connection";

/** A root-thread turn that just finished (read-aloud, notifications). */
export interface TurnFinished {
  sessionId: string;
  turnId: string;
  status: "completed" | "failed" | "interrupted";
}

type TurnListener = (event: TurnFinished) => void;
const turnListeners = new Set<TurnListener>();

/** Be told when a root-thread turn of a loaded transcript finishes. */
export function onTurnFinished(listener: TurnListener): () => void {
  turnListeners.add(listener);
  return () => turnListeners.delete(listener);
}

function finishedTurns(prev: TranscriptState, next: TranscriptState): TurnFinished[] {
  const out: TurnFinished[] = [];
  for (const turn of Object.values(next.turns)) {
    if (turn.threadId !== next.rootThreadId || turn.status === "running") continue;
    if (prev.turns[turn.id]?.status !== "running") continue;
    out.push({ sessionId: next.sessionId, turnId: turn.id, status: turn.status });
  }
  return out;
}

/**
 * A transcript nobody has watched for this long goes. Longer than its query is kept (5 minutes),
 * so whoever comes back after that loads it again.
 */
const KEPT_MS = 10 * 60_000;
/** How many watch each session's transcript, and what lets go of it after the last one. */
const watchers = new Map<string, number>();
const letGo = new Map<string, ReturnType<typeof setTimeout>>();

/** `record` without `id`; the same one when it isn't there. */
function without<T>(record: Record<string, T>, id: string): Record<string, T> {
  if (!(id in record)) return record;
  const { [id]: _, ...rest } = record;
  return rest;
}

interface TranscriptsState {
  byId: Record<string, TranscriptState>;
  /**
   * The sessions whose transcript is known to be as the server has it: watched, and caught up
   * since that watch began or the connection came back. Any other in `byId` is as old as the last
   * look at it: to be shown, but what comes next hasn't just been said.
   */
  current: Record<string, true>;
  /** Somebody watches the session from now on. Returns the end of that. */
  watch: (sessionId: string) => () => void;
  /**
   * Load (or refresh) a session from its snapshot, merged into what is already loaded: an
   * earlier page, or a page reaching back to a search hit, adds to the latest turns. Never goes
   * backwards in seq unless `replace` is set (after a `transcript_resync`).
   */
  load: (snap: SessionSnapshot, opts?: { replace?: boolean }) => void;
  /** Apply a live agent event. Ignored for sessions not loaded or already past `seq`. */
  apply: (sessionId: string, event: AgentEvent, seq: number, ts: string) => void;
  /** Apply a `transcript` message from a session watch. */
  applyTranscript: (msg: TranscriptMessage) => void;
}

/** Live transcripts of the sessions the user has opened. */
export const useTranscriptsStore = create<TranscriptsState>()((set, get) => ({
  byId: {},
  current: {},
  watch: (sessionId) => {
    clearTimeout(letGo.get(sessionId));
    letGo.delete(sessionId);
    watchers.set(sessionId, (watchers.get(sessionId) ?? 0) + 1);
    return () => {
      const left = (watchers.get(sessionId) ?? 1) - 1;
      if (left > 0) return void watchers.set(sessionId, left);
      watchers.delete(sessionId);
      set((s) => ({ current: without(s.current, sessionId) }));
      const forget = () => {
        letGo.delete(sessionId);
        set((s) => ({ byId: without(s.byId, sessionId) }));
      };
      letGo.set(sessionId, setTimeout(forget, KEPT_MS));
    };
  },
  load: (snap, opts) =>
    set((s) => {
      const existing = s.byId[snap.session.id];
      const loaded = transcriptFromSnapshot(snap);
      if (!existing || opts?.replace || leavesGap(existing, loaded))
        return { byId: { ...s.byId, [snap.session.id]: loaded } };
      if (coversTranscript(existing, loaded)) return s;
      return { byId: { ...s.byId, [snap.session.id]: mergeTranscripts(existing, loaded) } };
    }),
  apply: (sessionId, event, seq, ts) => {
    const existing = get().byId[sessionId];
    if (!existing || seq <= existing.seq) return;
    const next = applyAgentEvent(existing, event, { seq, ts });
    set((s) => ({ byId: { ...s.byId, [sessionId]: next } }));
    for (const f of finishedTurns(existing, next)) for (const l of turnListeners) l(f);
  },
  applyTranscript: (msg) => {
    const existing = get().byId[msg.sessionId];
    if (!existing) return;
    const next = applyTranscriptMessage(existing, msg);
    set((s) => ({
      byId: { ...s.byId, [msg.sessionId]: next },
      current:
        s.current[msg.sessionId] || !watchers.has(msg.sessionId)
          ? s.current
          : { ...s.current, [msg.sessionId]: true },
    }));
    for (const f of finishedTurns(existing, next)) for (const l of turnListeners) l(f);
  },
}));

// Cut off, nobody knows what is said meanwhile; each watch catches up once it is connected again.
useConnectionStore.subscribe(({ socket }, was) => {
  if (socket === "closed" && was.socket !== socket) useTranscriptsStore.setState({ current: {} });
});
