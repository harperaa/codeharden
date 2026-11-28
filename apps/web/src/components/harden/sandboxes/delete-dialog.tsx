import type { DeleteHardenSandboxResult, HardenLiveSandbox } from "@codeden/contracts";
import { useMutation, useQueryClient } from "@tanstack/react-query";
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
import { liveSandboxesKey } from "./use-sandboxes";

/**
 * Delete a sandbox by upstream's archive rule: the first Delete checks its clone and keeps a
 * sandbox holding work that isn't pushed (or that can't be checked), saying why in upstream's
 * words; only then is "Delete anyway" offered, which deletes that work for good.
 */
export function DeleteSandboxDialog({
  sandbox,
  onClose,
}: {
  sandbox: HardenLiveSandbox;
  onClose: () => void;
}) {
  const client = useClient();
  const queryClient = useQueryClient();
  const [kept, setKept] = useState<DeleteHardenSandboxResult | null>(null);
  const remove = useMutation({
    mutationFn: (force: boolean) =>
      client.hardenSandboxes.remove(sandbox.backend, sandbox.name, force),
    onSuccess: (result) => {
      void queryClient.invalidateQueries({ queryKey: liveSandboxesKey });
      if (result.status === "removed" || result.status === "none") {
        toast.success("Sandbox deleted", { description: result.message ?? undefined });
        onClose();
      } else {
        setKept(result);
      }
    },
    onError: (e) => toast.error("Sandbox not deleted", { description: e.message }),
  });
  const who = sandbox.sessionTitle ? `“${sandbox.sessionTitle}”` : sandbox.name;
  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="sm:max-w-md" data-testid="sandbox-delete-dialog">
        <DialogHeader>
          <DialogTitle>
            {kept ? "The sandbox was kept" : `Delete the sandbox of ${who}?`}
          </DialogTitle>
          <DialogDescription data-testid="sandbox-delete-message">
            {kept
              ? kept.message
              : `Its disk goes with it: the clone, terminals' history and anything the agent left there. ${
                  sandbox.orphan
                    ? ""
                    : "Its session is stopped and archived first, as archiving it would do."
                }`}
          </DialogDescription>
        </DialogHeader>
        {kept && (
          <p className="text-xs text-status-failed" data-testid="sandbox-delete-warning">
            Delete anyway deletes this work for good.
          </p>
        )}
        <DialogFooter>
          <Button variant="ghost" onClick={onClose}>
            {kept ? "Keep it" : "Cancel"}
          </Button>
          <Button
            variant="destructive"
            disabled={remove.isPending}
            onClick={() => remove.mutate(kept !== null)}
            data-testid={kept ? "sandbox-delete-anyway" : "sandbox-delete-confirm"}
          >
            {kept ? "Delete anyway" : "Delete"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
