import type { DenSnapshot, Snapshot } from "@codeden/contracts";
import { useQueryClient } from "@tanstack/react-query";
import { useEffect, useEffectEvent } from "react";
import { blockingVerb } from "@/components/shell/live-effects";
import { useAttention } from "@/components/shell/use-attention";
import { useClient } from "@/lib/api";
import { isBlockingKind } from "@/lib/attention/blocking";
import { denKey } from "@/lib/den";
import { platform } from "@/lib/platform";
import { snapshotKey, useSnapshotData } from "@/lib/queries";
import { onLiveEvent } from "@/lib/realtime";
import { startReadAloud } from "@/lib/voice/read-aloud";
import { isAskedHere } from "./live/elsewhere";

const TITLE = "The Den · CodeDen";

/**
 * The cues of the full app that make sense here (§11.1): the badge, the favicon and the title for
 * what waits, the sound, a desktop notification while nobody looks, and reading aloud for those
 * who turned it on. No toasts: the conversation asks by itself. A notification goes to the project
 * that asks (`show`); about something the Den doesn't ask, such as a question of the person's own
 * session, it shows its page (`openPage`).
 */
export function useDenAttention(
  openPage: (path: string) => void,
  show: (projectId: string | null) => void,
): void {
  const client = useClient();
  const queryClient = useQueryClient();
  const open = useSnapshotData((s) => s.inbox.filter((i) => i.status === "open").length, 0);
  useEffect(() => {
    platform.setBadge(open, TITLE);
    // Back to the usual title for whatever page comes next.
    return () => platform.setBadge(open);
  }, [open]);
  // After the badge, so a flashing title is redrawn on top of it.
  useAttention({ toasts: false, title: TITLE });
  const openItem = useEffectEvent((sessionId: string | null) => {
    window.focus();
    const app = queryClient.getQueryData<Snapshot>(snapshotKey);
    const den = queryClient.getQueryData<DenSnapshot>(denKey);
    if (app && !isAskedHere({ sessionId }, app, den))
      openPage(sessionId ? `/sessions/${sessionId}` : "/inbox");
    else if (app) show(app.sessions.find((s) => s.id === sessionId)?.projectId ?? null);
  });
  useEffect(
    () =>
      onLiveEvent((env) => {
        if (env.type !== "inbox.created" || !isBlockingKind(env.payload.item)) return;
        const settings = queryClient.getQueryData<Snapshot>(snapshotKey)?.settings.notifications;
        if (!settings?.browser || platform.isFocused()) return;
        const { id, kind, title, sessionId } = env.payload.item;
        platform.notify(blockingVerb[kind] ?? "CodeDen", {
          body: title,
          tag: id,
          onClick: () => openItem(sessionId),
        });
      }),
    [queryClient],
  );
  useEffect(() => startReadAloud(client, queryClient), [client, queryClient]);
}
