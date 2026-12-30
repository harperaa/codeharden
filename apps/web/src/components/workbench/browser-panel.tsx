import type { BrowserInput } from "@codeden/contracts";
import { Globe, Loader2 } from "lucide-react";
import { useCallback, useEffect, useState } from "react";
import { toast } from "sonner";
import { EmptyState } from "@/components/common/bits";
import { Button } from "@/components/ui/button";
import { platform } from "@/lib/platform";
import { BrowserCanvas } from "./browser/browser-canvas";
import { BrowserTabs } from "./browser/browser-tabs";
import { BrowserToolbar } from "./browser/browser-toolbar";
import { DevServerMenu } from "./browser/dev-servers";
import { NativeBrowserView } from "./browser/native-browser-view";
import { PageDialogLayer } from "./browser/page-dialog";
import { usePanelViewport, type ViewportMode } from "./browser/use-panel-viewport";
import { type SessionBrowser, useSessionBrowser } from "./browser/use-session-browser";

/**
 * The browser the agents drive (§12.2). In the desktop app it is a real browser view laid over
 * the panel (§17 Phase 2); elsewhere, and for a browser on the runner's Chromium, it is the
 * screencast, edge to edge. Either way the page is laid out at the panel's own size, and clicks,
 * keys and scrolling go straight to it.
 */
export function BrowserPanel({ sessionId }: { sessionId: string }) {
  const nativeCapable = platform.capabilities.nativeBrowser;
  const browser = useSessionBrowser(sessionId, nativeCapable);
  const native = nativeCapable && browser.engine === "native";
  const [mode, setMode] = useState<ViewportMode>("fit");
  const channel = browser.channel;
  const onInput = useCallback((input: BrowserInput) => channel?.input(input), [channel]);
  // Re-registering as a viewer makes the runner send its current picture.
  const onStall = useCallback(() => channel?.watch(), [channel]);
  // A native view has the panel's size already; only the screencast reports one.
  const measure = usePanelViewport(native ? null : channel, mode, browser.viewport?.mine);
  // The desktop window starts without frames; a browser on the runner's Chromium needs them.
  const needsFrames = nativeCapable && browser.open === true && browser.engine === "runner";
  useEffect(() => {
    if (needsFrames) channel?.watch();
  }, [needsFrames, channel]);
  const activeId = browser.activeTab?.tabId;
  const onDialogAnswer = useCallback(
    (dialogId: string, accept: boolean, text?: string) => {
      if (channel?.dialog(dialogId, accept, text)) return true;
      toast.error("Not connected to the browser", { description: "Answer again once it's back." });
      return false;
    },
    [channel],
  );

  if (browser.open === false) return <ClosedState sessionId={sessionId} browser={browser} />;
  if (browser.open === null) {
    return (
      <div className="flex h-full items-center justify-center gap-2 text-xs text-muted-foreground">
        <Loader2 className="size-3.5 animate-spin" />
        {browser.connection === "closed"
          ? "Reconnecting to the session browser…"
          : "Connecting to the session browser…"}
      </div>
    );
  }

  return (
    <div className="flex h-full flex-col" data-testid="browser-panel">
      <BrowserTabs sessionId={sessionId} browser={browser} />
      <BrowserToolbar
        sessionId={sessionId}
        browser={browser}
        native={native}
        viewportMode={mode}
        onViewportMode={setMode}
      />
      <div
        ref={measure}
        data-testid="browser-viewport"
        data-engine={browser.engine ?? undefined}
        data-viewport={
          browser.viewport
            ? `${browser.viewport.width}x${browser.viewport.height}@${browser.viewport.deviceScaleFactor}`
            : undefined
        }
        className="relative min-h-0 flex-1 overflow-hidden bg-background"
      >
        {native ? (
          <NativeBrowserView
            sessionId={sessionId}
            title={browser.activeTab?.title || "Session browser"}
            // The view paints over everything: it steps aside (a still of the page stays) so a
            // page dialog shows.
            covered={browser.dialogs.length > 0}
          />
        ) : (
          <BrowserCanvas
            onFrame={browser.onFrame}
            onInput={onInput}
            onStall={onStall}
            // Fill only when the page follows this panel; a preset or another viewer's size is
            // fitted inside instead of stretched.
            fit={mode === "fit" && browser.viewport?.mine ? "fill" : "contain"}
            title={browser.activeTab?.title || "Session browser"}
          />
        )}
        <PageDialogLayer
          dialogs={browser.dialogs}
          tabs={browser.tabs}
          activeTabId={activeId}
          onAnswer={onDialogAnswer}
        />
      </div>
    </div>
  );
}

function ClosedState({ sessionId, browser }: { sessionId: string; browser: SessionBrowser }) {
  return (
    <div className="flex h-full items-center justify-center" data-testid="browser-closed">
      <EmptyState
        icon={<Globe />}
        title="The session browser is closed"
        action={
          <div className="flex items-center gap-2">
            <Button size="sm" onClick={() => void browser.openBrowser()}>
              <Globe /> Open browser
            </Button>
            <DevServerMenu sessionId={sessionId} browser={browser} variant="button" />
          </div>
        }
      >
        It opens on its own when the agent uses a browser tool. Open it yourself to look at a dev
        server, and the agent will see the same page.
      </EmptyState>
    </div>
  );
}
