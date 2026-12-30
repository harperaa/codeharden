import type { TutorialProblem } from "@codeden/contracts";
import { TerminalView } from "@/components/on-demand";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { platform } from "@/lib/platform";

type Fix = NonNullable<TutorialProblem["fix"]>;

const TITLES: Record<Fix["kind"], string> = {
  login: "Sign in",
  install: "Install",
  upgrade: "Update",
  configure: "Set up",
};

/**
 * The tool's own sign-in or install in a terminal beside the conversation, as in first-run setup.
 * Closing it looks again whether that did it.
 */
export function FixDialog({ fix, onClose }: { fix: Fix | null; onClose: () => void }) {
  const url = fix?.url;
  return (
    <Dialog open={fix !== null} onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="sm:max-w-2xl">
        <DialogHeader>
          <DialogTitle>{fix ? TITLES[fix.kind] : ""}</DialogTitle>
          <DialogDescription>
            {fix?.kind === "login"
              ? "This is the tool's own sign-in. Finish it in your browser, then close this window."
              : "This runs in a terminal on the computer with CodeDen. Close the window when it's done."}
          </DialogDescription>
        </DialogHeader>
        <div className="h-64 overflow-hidden rounded-lg border border-border">
          {fix?.command && <TerminalView sessionId={null} command={fix.command} ephemeral />}
        </div>
        <div className="flex items-center justify-between">
          {url ? (
            <Button variant="ghost" size="sm" onClick={() => platform.openExternal(url)}>
              Read more
            </Button>
          ) : (
            <span />
          )}
          <Button onClick={onClose}>Done, check again</Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}
