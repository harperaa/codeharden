import type { ProdPreviewState, ProdPreviewStep } from "@codeden/contracts";
import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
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
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { useClient } from "@/lib/api";

/** Switching it off: delete its home (the default; always for a copy with credentials)? */
export function ProdPreviewStopDialog({
  state,
  open,
  stopping,
  onStop,
  onCancel,
}: {
  state: ProdPreviewState;
  open: boolean;
  stopping: boolean;
  onStop: (deleteHome: boolean) => void;
  onCancel: () => void;
}) {
  const [deleteHome, setDeleteHome] = useState(true);
  const forced = state.credentials;
  return (
    <AlertDialog open={open} onOpenChange={(o) => !o && onCancel()}>
      <AlertDialogContent data-testid="prod-preview-stop">
        <AlertDialogHeader>
          <AlertDialogTitle>Stop the prod preview?</AlertDialogTitle>
          <AlertDialogDescription>
            The preview's server and its runner stop. Agents running in it stop with them.
          </AlertDialogDescription>
        </AlertDialogHeader>
        <label className="flex items-start gap-2 text-xs">
          <input
            type="checkbox"
            checked={forced || deleteHome}
            disabled={forced}
            onChange={(e) => setDeleteHome(e.target.checked)}
            data-testid="prod-preview-delete-home"
          />
          <span>
            Delete its home (its database, settings and project clones)
            {forced && (
              <span className="block text-muted-foreground">
                It had your credentials, so it is always deleted.
              </span>
            )}
            {!forced && !deleteHome && (
              <span className="block text-muted-foreground">
                Kept, it can be reused at the next start.
              </span>
            )}
          </span>
        </label>
        <AlertDialogFooter>
          <AlertDialogCancel>Cancel</AlertDialogCancel>
          <AlertDialogAction
            disabled={stopping}
            data-testid="prod-preview-stop-confirm"
            onClick={(event) => {
              event.preventDefault();
              onStop(forced || deleteHome);
            }}
          >
            Stop
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}

const STEP_LABEL: Record<ProdPreviewStep["name"], string> = {
  home: "Home",
  install: "Install",
  build: "Build",
  start: "Start",
};

/** How long a step took, or has been running. */
export function stepDuration(step: ProdPreviewStep, now: number): string | null {
  if (!step.startedAt) return null;
  const end = step.endedAt ? Date.parse(step.endedAt) : now;
  const seconds = Math.max(0, Math.round((end - Date.parse(step.startedAt)) / 1000));
  return seconds < 60 ? `${seconds}s` : `${Math.floor(seconds / 60)}m ${seconds % 60}s`;
}

/** Each step with its state and duration, and the output: the last lines, or all of it. */
export function ProdPreviewDetailsDialog({
  state,
  open,
  onClose,
}: {
  state: ProdPreviewState;
  open: boolean;
  onClose: () => void;
}) {
  const client = useClient();
  const [full, setFull] = useState(false);
  const log = useQuery({
    // The status is in the key: when it changes (a failure, ready) the log is read once more.
    queryKey: ["prod-preview", "log", state.sessionId, state.status],
    queryFn: () => client.prodPreview.log(state.sessionId),
    enabled: open,
    refetchInterval:
      state.status === "building" || state.status === "starting"
        ? 2_000
        : state.status === "running"
          ? 5_000
          : false,
  });
  const lines = log.data?.lines ?? [];
  const shown = full ? lines : lines.slice(-40);
  const now = Date.now();
  return (
    <Dialog open={open} onOpenChange={(o) => !o && onClose()}>
      <DialogContent
        className="max-h-[calc(100dvh-2rem)] grid-cols-[minmax(0,1fr)] overflow-y-auto scroll-thin sm:max-w-2xl"
        data-testid="prod-preview-details"
      >
        <DialogHeader>
          <DialogTitle>Prod preview</DialogTitle>
          <DialogDescription>
            {state.branch ?? "(detached)"} @ {state.head?.slice(0, 12) ?? "?"}
            {state.port ? ` · port ${state.port}` : ""}
            {state.version ? ` · ${state.version}` : ""}
          </DialogDescription>
        </DialogHeader>
        <ol className="space-y-1 text-xs">
          {state.steps.map((step) => (
            <li
              key={step.name}
              className="flex items-center gap-3"
              data-testid={`prod-preview-step-${step.name}`}
            >
              <span className="w-14 font-medium">{STEP_LABEL[step.name]}</span>
              <span className="w-16 text-muted-foreground" data-status={step.status}>
                {step.status}
              </span>
              <span className="w-14 text-muted-foreground">{stepDuration(step, now) ?? ""}</span>
              <span className="min-w-0 flex-1 truncate font-mono text-[11px]" title={step.command}>
                {step.command}
                {step.exitCode !== null && step.status === "failed"
                  ? ` (exit ${step.exitCode})`
                  : ""}
              </span>
            </li>
          ))}
        </ol>
        {state.message && <p className="text-xs text-status-failed">{state.message}</p>}
        <pre
          ref={(el) => {
            // The end of the output is what matters (the failure, the address): start there.
            if (el) el.scrollTop = el.scrollHeight;
          }}
          className="max-h-80 overflow-auto rounded-md bg-muted/50 px-3 py-2 font-mono text-[11px] leading-[1.5] whitespace-pre-wrap wrap-anywhere text-muted-foreground scroll-thin"
        >
          {shown.join("\n") || "No output yet."}
        </pre>
        {!full && lines.length > shown.length && (
          <Button
            size="xs"
            variant="ghost"
            className="justify-self-start"
            onClick={() => setFull(true)}
          >
            Full log ({lines.length} lines)
          </Button>
        )}
      </DialogContent>
    </Dialog>
  );
}
