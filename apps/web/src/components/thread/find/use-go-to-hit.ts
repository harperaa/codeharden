import type { Session, TranscriptSearchHit } from "@codeden/contracts";
import { useCallback, useEffect, useRef, useState } from "react";
import { toast } from "sonner";
import { useClient } from "@/lib/api";
import { useInPageWindow } from "@/lib/page-window";
import { TRANSCRIPT_PAGE_TURNS } from "@/lib/queries";
import { hasRightPanel } from "@/lib/session-workspace";
import { useViewport } from "@/lib/viewport";
import { useLayoutStore } from "@/stores/layout";
import { useTranscriptsStore } from "@/stores/transcripts";

/** The item a thread's transcript shows: the match last found in it, or what its page opened at. */
export function useFoundItem(openedAt: string | undefined) {
  const [found, setFound] = useState<{ item: string; openedAt?: string; times: number }>();
  const onFound = useCallback(
    (item: string) => setFound((f) => ({ item, openedAt, times: (f?.times ?? 0) + 1 })),
    [openedAt],
  );
  // The page was sent to another item since (a hit in the command palette): that one counts.
  const current = found && found.openedAt === openedAt ? found : undefined;
  return {
    focusItemId: current?.item ?? openedAt,
    /** Another number asks for the same item once more. */
    focusTimes: current?.times ?? 0,
    onFound,
  };
}

/**
 * Take the transcript to a match: loads the turns back to it when they aren't loaded yet, then
 * `onFound` gets the item of the session's own thread to show. A match inside a subagent's thread
 * is shown at the subagent's card, and its thread opens beside it at the match, unless the panel
 * would cover the transcript and the find bar (phones, tablets, the Den's window).
 */
export function useGoToHit(session: Session, onFound: (itemId: string) => void) {
  const client = useClient();
  const { sheetPanels } = useViewport();
  const isInWindow = useInPageWindow();
  const beside = hasRightPanel(session) && !sheetPanels && !isInWindow;
  const sessionId = session.id;
  const [loading, setLoading] = useState(false);
  // Only the latest request counts: a slow one must not pull the transcript back.
  const latest = useRef(0);
  useEffect(
    () => () => {
      latest.current++;
    },
    [],
  );

  const go = useCallback(
    async (hit: TranscriptSearchHit) => {
      const mine = ++latest.current;
      const isLoaded = () =>
        Boolean(useTranscriptsStore.getState().byId[sessionId]?.items[hit.anchorItemId]);
      if (!isLoaded()) {
        setLoading(true);
        try {
          const snap = await client.getSessionSnapshot(sessionId, {
            turns: TRANSCRIPT_PAGE_TURNS,
            item: hit.anchorItemId,
          });
          if (mine !== latest.current) return;
          useTranscriptsStore.getState().load(snap);
        } catch (error) {
          if (mine !== latest.current) return;
          toast.error("Couldn't load this part of the session", {
            description: error instanceof Error ? error.message : undefined,
          });
          return;
        } finally {
          if (mine === latest.current) setLoading(false);
        }
      } else setLoading(false);
      onFound(hit.anchorItemId);
      if (beside && hit.anchorItemId !== hit.itemId)
        useLayoutStore.getState().openChildThread(sessionId, hit.threadId, hit.itemId);
    },
    [client, sessionId, onFound, beside],
  );
  return { go, loading };
}
