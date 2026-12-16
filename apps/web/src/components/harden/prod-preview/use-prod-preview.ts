import type { ProdPreviewState, StartProdPreviewRequest } from "@codeden/contracts";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import type { CodeDenClient } from "@/lib/api";
import { useClient } from "@/lib/api";
import { platform } from "@/lib/platform";

export const prodPreviewKey = ["prod-preview"] as const;
export const prodPreviewListKey = [...prodPreviewKey, "list"] as const;
const stateKey = (sessionId: string) => [...prodPreviewKey, "session", sessionId] as const;

/** Often while it builds or starts, rarely otherwise. */
function pollEvery(state: ProdPreviewState | undefined): number {
  if (!state) return 5_000;
  if (state.status === "building" || state.status === "starting" || state.status === "stopping") {
    return 1_500;
  }
  return 5_000;
}

/**
 * Open a running preview. The link carries the preview's install token, so it is asked for
 * only at the click, from this computer. In a browser the tab is opened at once (a tab opened
 * after a wait is blocked as a pop-up) and cut off from this page before it is sent anywhere;
 * the desktop app opens it as it opens every outside link.
 */
export async function openProdPreview(client: CodeDenClient, sessionId: string): Promise<void> {
  if (platform.capabilities.osIntegration) {
    const { url } = await client.prodPreview.link(sessionId);
    platform.openExternal(url);
    return;
  }
  const tab = window.open("about:blank", "_blank");
  if (tab) tab.opener = null;
  try {
    const { url } = await client.prodPreview.link(sessionId);
    if (tab) tab.location.href = url;
    else platform.openExternal(url);
  } catch (error) {
    tab?.close();
    throw error;
  }
}

/** A session's prod preview and the actions on it. */
export function useProdPreview(sessionId: string) {
  const client = useClient();
  const queryClient = useQueryClient();
  const key = stateKey(sessionId);
  const state = useQuery({
    queryKey: key,
    queryFn: () => client.prodPreview.state(sessionId),
    refetchInterval: (query) => pollEvery(query.state.data),
    retry: false,
  });
  const done = (next: ProdPreviewState) => {
    queryClient.setQueryData(key, next);
    void queryClient.invalidateQueries({ queryKey: prodPreviewListKey });
  };
  const failed = (what: string) => (error: Error) => {
    toast.error(what, { description: error.message });
    void queryClient.invalidateQueries({ queryKey: key });
  };
  const start = useMutation({
    mutationFn: (req: StartProdPreviewRequest) => client.prodPreview.start(sessionId, req),
    onSuccess: done,
    onError: failed("Prod preview not started"),
  });
  const stop = useMutation({
    mutationFn: (deleteHome: boolean) => client.prodPreview.stop(sessionId, deleteHome),
    onSuccess: done,
    onError: failed("Prod preview not stopped"),
  });
  const open = useMutation({
    mutationFn: () => openProdPreview(client, sessionId),
    onError: failed("Prod preview not opened"),
  });
  return { state: state.data, start, stop, open };
}
