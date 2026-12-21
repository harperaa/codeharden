import type { DevPreviewState } from "@codeden/contracts";
import { useRouter } from "@tanstack/react-router";
import { Box, PanelRight } from "lucide-react";
import { toast } from "sonner";
import { useClient } from "@/lib/api";
import { useLayoutStore } from "@/stores/layout";

/**
 * Where a session's preview runs when it runs in its sandbox, as a short chip: "in Docker".
 * Nothing shows for a preview on this computer.
 */
export function DevPreviewSandboxChip({ state }: { state: DevPreviewState }) {
  if (!state.sandbox) return null;
  return (
    <span
      className="inline-flex items-center gap-1 text-muted-foreground"
      title={`It runs in this session's sandbox (${state.sandbox.label}), not on this computer.`}
      data-testid="dev-preview-sandbox"
    >
      <Box className="size-3" />
      in {state.sandbox.label}
    </span>
  );
}

/**
 * The link of a preview in a session's sandbox. Its address is the sandbox's `localhost`, which
 * this computer's browser can't reach, so it opens in the session's browser panel, whose browser
 * runs in the sandbox. The server opens the address it built; this sends only the session.
 * `goTo`: open the session's page first (the Dev Servers page).
 */
export function DevPreviewSandboxLink({
  state,
  goTo = false,
}: {
  state: DevPreviewState;
  goTo?: boolean;
}) {
  const client = useClient();
  // The strip also renders where there is no router around it.
  const router = useRouter({ warn: false }) as ReturnType<typeof useRouter> | undefined;
  const openRightTab = useLayoutStore((s) => s.openRightTab);
  const { sessionId, url } = state;
  if (!sessionId || !url) return null;
  const text = url.replace(/\/$/, "");
  return (
    <button
      type="button"
      className="inline-flex items-center gap-1 font-mono text-foreground underline-offset-2 hover:underline"
      title="Open it in the session's browser panel, which runs in the sandbox"
      data-testid="dev-preview-url"
      data-place="sandbox"
      onClick={async () => {
        try {
          await client.devPreview.openInSandbox(sessionId);
          if (goTo) await router?.navigate({ to: "/sessions/$sessionId", params: { sessionId } });
          openRightTab("browser");
        } catch (error) {
          toast.error("Couldn't open the preview", {
            description: error instanceof Error ? error.message : String(error),
          });
        }
      }}
    >
      {text}
      <PanelRight className="size-3" />
    </button>
  );
}
