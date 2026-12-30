import type { VerificationOpenItem } from "@codeden/contracts";
import { useState } from "react";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Textarea } from "@/components/ui/textarea";
import { useDialogSession } from "./dialogs";
import { useVerificationActions } from "./use-verification";

/** Shown on a pull request whose latest run stopped on its size. */
export const isOversize = (o: VerificationOpenItem) =>
  o.state !== "running" && o.failures.some((f) => f.check === "size");

/** The owner allows one pull request's size (this computer only). */
export function AllowSizeDialog({
  projectId,
  item,
  onClose,
}: {
  projectId: string;
  item: VerificationOpenItem | null;
  onClose: () => void;
}) {
  const { allowSize } = useVerificationActions();
  const session = useDialogSession(item ? `${item.prNumber}:${item.headSha}` : null);
  const [draft, setDraft] = useState({ session: 0, reason: "" });
  const reason = draft.session === session.id ? draft.reason : "";
  return (
    <Dialog open={item !== null} onOpenChange={(o) => !o && onClose()}>
      <DialogContent
        className="sm:max-w-md"
        data-testid="verification-allow-size"
        onCloseAutoFocus={session.onCloseAutoFocus}
      >
        <DialogHeader>
          <DialogTitle>Allow the size of #{item?.prNumber}</DialogTitle>
          <DialogDescription>
            It may stay over the size limit, up to 20% more than now, and its verification goes on.
            Only the size is settled: CI, the review, tests and protected areas still count. It only
            works on the computer running the app.
          </DialogDescription>
        </DialogHeader>
        <Textarea
          aria-label="Why it may be this large"
          placeholder="Why it may be this large"
          maxLength={500}
          value={reason}
          onChange={(e) => setDraft({ session: session.id, reason: e.target.value })}
        />
        <DialogFooter>
          <Button variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <Button
            disabled={!reason.trim() || allowSize.isPending || !item}
            onClick={() => {
              if (!item) return;
              const mine = session.id;
              allowSize.mutate(
                { projectId, prNumber: item.prNumber, reason: reason.trim() },
                { onSuccess: () => session.current(mine) && onClose() },
              );
            }}
          >
            Allow size
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
