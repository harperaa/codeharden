import { useEffect, useState } from "react";
import { useClient } from "@/lib/api";
import { TRANSCRIPT_PAGE_TURNS } from "@/lib/queries";
import { subagentLoaded } from "@/lib/transcript/subagents";
import { useTranscriptsStore } from "@/stores/transcripts";

/**
 * Loads the thread of a subagent whose turn isn't loaded (§6): the snapshot page that reaches
 * back to its item, as for a search hit, merged into the session's transcript. Does nothing
 * without `itemId`, or once the turn is loaded. `loading` while the thread is still to come.
 */
export function useSubagentThread(
  sessionId: string,
  itemId: string | undefined,
): { loading: boolean; error: Error | null; retry: () => void } {
  const client = useClient();
  const missing = useTranscriptsStore((s) => {
    const t = s.byId[sessionId];
    return Boolean(itemId && t && !subagentLoaded(t, itemId));
  });
  const [attempt, setAttempt] = useState(0);
  const [settled, setSettled] = useState<{ error: Error | null } | null>(null);
  // biome-ignore lint/correctness/useExhaustiveDependencies: `attempt` asks again (Try again).
  useEffect(() => {
    if (!missing || !itemId) return;
    let over = false;
    setSettled(null);
    client
      .getSessionSnapshot(sessionId, { turns: TRANSCRIPT_PAGE_TURNS, item: itemId })
      .then((snap) => {
        if (over) return;
        useTranscriptsStore.getState().load(snap);
        setSettled({ error: null });
      })
      .catch((error: unknown) => {
        if (!over) setSettled({ error: error instanceof Error ? error : new Error(String(error)) });
      });
    return () => {
      over = true;
    };
  }, [client, sessionId, itemId, missing, attempt]);
  return {
    loading: missing && settled === null,
    error: missing ? (settled?.error ?? null) : null,
    retry: () => setAttempt((n) => n + 1),
  };
}
