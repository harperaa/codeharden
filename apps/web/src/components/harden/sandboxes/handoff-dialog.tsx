import { HARDEN_HANDOFF_TEXT, type HardenHandoffTarget, type Session } from "@codeden/contracts";
import { useQueryClient } from "@tanstack/react-query";
import { useRouter } from "@tanstack/react-router";
import { useState } from "react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { useClient } from "@/lib/api";
import { ApiRequestError } from "@/lib/api/http";
import { handoffKey, useHandoffOptions } from "./handoff-menu";
import { placementKeys } from "./use-placements";

/**
 * "Continue on …" (§8.3 option B): what happens, said before anything does. The server checks the
 * target first and refuses before any change; uncommitted work is asked about (a `wip:` commit, or
 * cancel), never dropped; a running turn is waited for. On success the new session opens.
 */
export function HandoffDialog({
  session,
  target,
  onClose,
}: {
  session: Session;
  target: HardenHandoffTarget;
  onClose: () => void;
}) {
  const client = useClient();
  const queries = useQueryClient();
  // The router isn't around in every render of the composer.
  const router = useRouter({ warn: false }) as ReturnType<typeof useRouter> | undefined;
  const options = useHandoffOptions(session, true).data;
  const [busy, setBusy] = useState(false);
  const [uncommitted, setUncommitted] = useState<string | null>(null);
  const [failed, setFailed] = useState<string | null>(null);
  const running = options?.turnRunning ?? false;
  const branch = options?.branch ?? session.branch ?? "its branch";
  const title = session.title ?? session.purpose;

  const go = async (commit: boolean) => {
    setBusy(true);
    setFailed(null);
    try {
      const done = await client.hardenSandboxes.startHandoff(session.id, {
        to: target.backend,
        uncommitted: commit ? "commit" : "refuse",
      });
      void queries.invalidateQueries({ queryKey: handoffKey(session.id) });
      void queries.invalidateQueries({ queryKey: placementKeys.all });
      toast.success(
        done.status === "started"
          ? `Continues on ${done.to.label}`
          : `Starting on ${done.to.label}; this session turns read-only once it runs`,
      );
      onClose();
      await router?.navigate({
        to: "/sessions/$sessionId",
        params: { sessionId: done.to.sessionId },
      });
    } catch (error) {
      if (error instanceof ApiRequestError && error.code === "uncommitted_changes") {
        setUncommitted(error.message);
      } else {
        setFailed(error instanceof Error ? error.message : String(error));
      }
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog open onOpenChange={(open) => !open && !busy && onClose()}>
      <DialogContent className="sm:max-w-lg" data-testid="handoff-dialog">
        <DialogHeader>
          <DialogTitle>
            Continue “{title}” on {target.label}?
          </DialogTitle>
          <DialogDescription asChild>
            <ul className="list-disc space-y-1.5 pl-4 text-left">
              <li>
                Its work is committed (you're asked first if anything isn't), the branch{" "}
                <code className="font-mono">{branch}</code> is pushed, and a new session starts on{" "}
                {target.label} from it, with a brief of this one: what was asked, what is done, what
                is open.
              </li>
              <li>{HARDEN_HANDOFF_TEXT.notAMove}</li>
              <li>{HARDEN_HANDOFF_TEXT.lost}</li>
              <li>
                This session then becomes read-only, with a link to the new one. Its sandbox is
                released by the archive rule: one that holds work nowhere else is kept.
              </li>
            </ul>
          </DialogDescription>
        </DialogHeader>
        {running && (
          <p className="text-xs text-status-waiting" data-testid="handoff-waiting">
            A turn is running. This waits for it to finish (or interrupt it yourself), then you can
            continue.
          </p>
        )}
        {uncommitted && (
          <div
            className="rounded-md border border-status-waiting/40 bg-status-waiting/5 p-2 text-xs"
            data-testid="handoff-uncommitted"
          >
            {uncommitted} Nothing has changed yet.
          </div>
        )}
        {failed && (
          <p className="text-xs text-status-failed" role="alert" data-testid="handoff-failed">
            {failed}
          </p>
        )}
        <DialogFooter>
          <Button variant="ghost" disabled={busy} onClick={onClose}>
            Cancel
          </Button>
          {uncommitted ? (
            <Button disabled={busy} onClick={() => void go(true)} data-testid="handoff-commit">
              Commit as wip: and continue
            </Button>
          ) : (
            <Button
              disabled={busy || running}
              onClick={() => void go(false)}
              data-testid="handoff-confirm"
            >
              {running ? "Waiting for the turn…" : busy ? "Handing over…" : "Continue"}
            </Button>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
