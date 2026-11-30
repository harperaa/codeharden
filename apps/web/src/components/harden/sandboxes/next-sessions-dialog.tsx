import type { HardenPlacement, HardenSessionPlace, Session } from "@codeden/contracts";
import { useQueryClient } from "@tanstack/react-query";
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
import { useProjectActions } from "@/lib/project-actions";
import { useProject } from "@/lib/queries";
import { placementKeys } from "./use-placements";

/**
 * Choosing another place in a running session (§8.2, option A): the session stays where it
 * started, and the project's new sessions start there instead (upstream's `execution.backend`,
 * which factory and automation sessions follow too). Continuing this session elsewhere is a
 * separate handoff, not offered here.
 */
export function NextSessionsDialog({
  session,
  current,
  target,
  pageDefault,
  onClose,
}: {
  session: Session;
  current: HardenSessionPlace;
  target: HardenPlacement;
  /** The Sandboxes page's default, which a project on this computer starts at. */
  pageDefault: HardenPlacement | null;
  onClose: () => void;
}) {
  const project = useProject(session.projectId);
  const { setExecutionBackend } = useProjectActions();
  const queryClient = useQueryClient();
  const [saving, setSaving] = useState(false);
  const name = project?.name ?? "this project";
  // A project on this computer starts at the Sandboxes page's default when that is elsewhere.
  const overridden =
    target.backend === "local" && pageDefault && pageDefault.backend !== "local"
      ? pageDefault
      : null;

  const confirm = async () => {
    if (!project) return;
    setSaving(true);
    const saved = await setExecutionBackend(project, target.backend);
    setSaving(false);
    if (!saved) return;
    void queryClient.invalidateQueries({ queryKey: placementKeys.all });
    toast.success(`New sessions in ${name} start on ${overridden?.label ?? target.label}`);
    onClose();
  };

  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="sm:max-w-md" data-testid="runs-on-next-dialog">
        <DialogHeader>
          <DialogTitle>
            Start new sessions in {name} on {target.label}?
          </DialogTitle>
          <DialogDescription>
            This session stays on {current.label}: a session keeps the place it started in, with its
            clone, its terminals and its conversation. Your next sessions in {name} start on{" "}
            {target.label}, and so do the factory's and automations'.
          </DialogDescription>
        </DialogHeader>
        {overridden && (
          <p className="text-xs text-muted-foreground" data-testid="runs-on-next-page-default">
            A project on this computer starts its new sessions on {overridden.label}, the default in
            Settings › Sandboxes. Change it there to start them on this computer.
          </p>
        )}
        <DialogFooter>
          <Button variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <Button
            disabled={saving || !project}
            onClick={() => void confirm()}
            data-testid="runs-on-next-confirm"
          >
            Use for new sessions
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
