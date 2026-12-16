import type { DevPreviewSandbox, DevPreviewSettings } from "@codeden/contracts";
import type { ReactNode } from "react";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";

/**
 * The one question before a project's dev preview commands are stored: it shows the exact
 * commands, the port variables and what happens on the PM thread, and only "Save and allow"
 * calls `onConfirm`. The settings form and the switch at the top of a thread both ask it; there
 * is no other way to a stored command.
 */
export function DevPreviewConfirmDialog({
  asking,
  baseBranch,
  sandbox = null,
  saving,
  onConfirm,
  onCancel,
  children,
}: {
  /** The settings to confirm; null keeps the dialog closed. */
  asking: DevPreviewSettings | null;
  /** The project's base branch, named when the PM thread's preview would follow it. */
  baseBranch: string | null;
  /**
   * Asked from the switch of a session that runs in a sandbox: its preview starts there, so the
   * question says so instead of "on this computer".
   */
  sandbox?: DevPreviewSandbox | null;
  saving: boolean;
  onConfirm: (settings: DevPreviewSettings) => void;
  onCancel: () => void;
  /** More to say under the commands (where the values come from, a way to edit them). */
  children?: ReactNode;
}) {
  return (
    <AlertDialog open={asking !== null} onOpenChange={(open) => !open && onCancel()}>
      {/* No taller than the window: a column whose first part scrolls and whose footer doesn't,
          so the two buttons stay in view however short the window is. */}
      <AlertDialogContent
        className="flex max-h-[calc(100dvh-2rem)] flex-col"
        data-testid="dev-preview-confirm"
      >
        {/* The side margins take the scrollbar to the dialog's edge and leave room for a
            focus ring, which a scrolling box would cut off. */}
        <div
          className="-mx-4 flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto px-4 scroll-thin"
          data-testid="dev-preview-confirm-body"
        >
          <AlertDialogHeader>
            <AlertDialogTitle data-testid="dev-preview-confirm-title">
              {sandbox
                ? "Run these commands in this session's sandbox?"
                : "Run these commands on this computer?"}
            </AlertDialogTitle>
            {sandbox ? (
              <AlertDialogDescription data-testid="dev-preview-confirm-where">
                This session runs in a sandbox ({sandbox.label}), so its preview runs there, not on
                this computer: the sandbox's runner runs them in the session's copy of the
                repository whenever its preview starts. They run the repository's own code (its dev
                script, and install scripts in the prepare step), including what the agent wrote,
                with no approval step and with access to everything in the sandbox. Once saved, they
                are the project's commands everywhere: sessions on this computer and the PM thread
                run the same ones on this computer when their preview starts. Previews that are
                running stop now.
              </AlertDialogDescription>
            ) : (
              <AlertDialogDescription data-testid="dev-preview-confirm-where">
                The app runs them as you, in this project's worktrees, whenever a preview starts.
                They run the repository's own code (its dev script, and install scripts in the
                prepare step), including what an agent wrote in a session, with no approval step and
                with access to everything you can read. A session that runs in a sandbox runs the
                same commands in its sandbox instead. Previews that are running stop now: the PM
                thread's starts again with the new commands, a session's when you turn it on again.
              </AlertDialogDescription>
            )}
          </AlertDialogHeader>
          <div className="space-y-2 text-xs">
            <Shown label="Dev command" command={asking?.command} />
            {asking?.prepareCommand && (
              <Shown label="Prepare command" command={asking.prepareCommand} />
            )}
            <p className="text-2xs text-muted-foreground">
              Ports go in {asking?.portVars.join(", ")}.{" "}
              {asking?.urlFrom === "output"
                ? "The link is the first local address the dev command prints."
                : "The link opens the first port."}{" "}
              {asking?.pmEnabled
                ? `A preview of the base branch${baseBranch ? ` (${baseBranch})` : ""} starts for the PM thread, and follows that branch only.`
                : "No preview starts for the PM thread."}
            </p>
            {children}
          </div>
        </div>
        <AlertDialogFooter className="shrink-0">
          <AlertDialogCancel>Cancel</AlertDialogCancel>
          <AlertDialogAction
            data-testid="dev-preview-confirm-run"
            disabled={saving}
            onClick={(event) => {
              event.preventDefault();
              if (asking) onConfirm(asking);
            }}
          >
            Save and allow
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}

function Shown({ label, command }: { label: string; command: string | undefined }) {
  return (
    <div>
      <div className="mb-1 text-2xs text-muted-foreground">{label}</div>
      <pre className="overflow-auto rounded-md bg-muted/60 px-3 py-2 font-mono text-[11.5px] whitespace-pre-wrap wrap-anywhere">
        {command}
      </pre>
    </div>
  );
}
