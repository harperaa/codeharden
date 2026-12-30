import type { Session } from "@codeden/contracts";
import { useMutation } from "@tanstack/react-query";
import { PanelRight, Square, SquareTerminal } from "lucide-react";
import { toast } from "sonner";
import { IconAction } from "@/components/common/icon-action";
import { Button } from "@/components/ui/button";
import { useClient } from "@/lib/api";
import { useInPageWindow } from "@/lib/page-window";
import { hasRightPanel } from "@/lib/session-workspace";
import { formatCombo, shortcut } from "@/lib/shortcuts";
import { cn } from "@/lib/utils";
import { useViewport } from "@/lib/viewport";
import { useLayoutStore } from "@/stores/layout";
import { ThreadMenu } from "./thread-menu";

/** What you can do with the thread on screen: stop its turn, open its panels, and the ⋯ menu. */
export function ThreadActions({ session, running }: { session: Session; running: boolean }) {
  const client = useClient();
  const layout = useLayoutStore();
  const { sheetPanels, phone } = useViewport();
  const isInWindow = useInPageWindow();
  const panelOpen =
    sheetPanels || isInWindow ? layout.rightSheetOpen : !layout.focusMode && layout.rightOpen;
  const drawerOpen = !layout.focusMode && layout.drawerOpen;
  const stop = useMutation({
    mutationFn: () => client.interrupt(session.id),
    onSuccess: () => toast("Turn stopped"),
  });
  return (
    <div className="flex shrink-0 items-center gap-0.5">
      {running && (
        <Button
          size="sm"
          variant="ghost"
          className="text-muted-foreground hover:text-status-failed"
          onClick={() => stop.mutate()}
          disabled={stop.isPending}
          aria-label="Stop turn"
          title={`Stop the turn (${formatCombo(shortcut("stop").combo)})`}
        >
          <Square className="size-2.5! fill-current" /> Stop
        </Button>
      )}
      {/* Phones and the Den's window use the panel's Terminal tab instead of the bottom drawer. */}
      {!phone && !isInWindow && (
        <IconAction
          label="Toggle terminal"
          hint={`Terminal (${formatCombo(shortcut("terminal").combo)})`}
          onClick={() => layout.toggleDrawer()}
          aria-pressed={drawerOpen}
          className={cn(drawerOpen && "bg-accent text-foreground")}
        >
          <SquareTerminal />
        </IconAction>
      )}
      {hasRightPanel(session) && (
        <IconAction
          label="Toggle right panel"
          hint={`Changes, files, browser and details (${formatCombo(shortcut("rightPanel").combo)})`}
          onClick={() => layout.toggleRight(!panelOpen)}
          aria-pressed={panelOpen}
          className={cn(panelOpen && "bg-accent text-foreground")}
        >
          <PanelRight />
        </IconAction>
      )}
      <ThreadMenu session={session} running={running} />
    </div>
  );
}
