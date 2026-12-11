import {
  VerificationCheckName as CheckNames,
  type VerificationCheckName,
  type VerificationEscape,
} from "@codeden/contracts";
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
import { useOutsideTools, useVerificationActions, words } from "./use-verification";

/**
 * The phase 3b dialogs of the Verification page (`docs/codeharden-verification-page.md`): a
 * fix-forward candidate confirmed or dismissed, and the outside review tools confirmed. Both
 * change the record or the settings, so the server takes them only from the computer running
 * the app.
 */

export type CandidateDecision = { escape: VerificationEscape; decision: "confirm" | "dismiss" };

/** Confirm a fix-forward candidate as an escape, or dismiss it, with why. */
export function CandidateDialog({
  pending,
  onClose,
}: {
  pending: CandidateDecision | null;
  onClose: () => void;
}) {
  const { decideEscape } = useVerificationActions();
  const session = useDialogSession(pending ? `${pending.escape.id}:${pending.decision}` : null);
  const empty = { session: session.id, reason: "", check: "unknown" as const };
  const [stored, setDraft] = useState<{
    session: number;
    reason: string;
    check: VerificationCheckName | "unknown";
  }>(empty);
  const draft = stored.session === session.id ? stored : empty;
  const set = (change: Partial<typeof draft>) => setDraft({ ...draft, ...change });
  const confirm = pending?.decision === "confirm";
  const e = pending?.escape;
  return (
    <Dialog open={pending !== null} onOpenChange={(o) => !o && onClose()}>
      <DialogContent
        className="sm:max-w-md"
        data-testid="verification-candidate"
        onCloseAutoFocus={session.onCloseAutoFocus}
      >
        <DialogHeader>
          <DialogTitle>
            {confirm ? "Confirm" : "Dismiss"} #{e?.ref} as a fix of #{e?.prNumber}
          </DialogTitle>
          <DialogDescription>
            {confirm
              ? `Counts as an escape against #${e?.prNumber}: it passed verification, and #${e?.ref} fixed a problem it brought.`
              : `Kept with your reason and counted nowhere: #${e?.ref} was a follow-up, not a fix of a problem in #${e?.prNumber}.`}{" "}
            Only on the computer running the app.
          </DialogDescription>
        </DialogHeader>
        {e?.note && <p className="text-xs text-muted-foreground">{e.note}</p>}
        {confirm && (
          <label className="flex items-center gap-2 text-sm">
            Should have caught it
            <select
              className="rounded-md border border-input bg-transparent px-2 py-1 text-sm"
              value={draft.check}
              onChange={(ev) =>
                set({ check: ev.target.value as VerificationCheckName | "unknown" })
              }
            >
              <option value="unknown">not sure</option>
              {CheckNames.options.map((c) => (
                <option key={c} value={c}>
                  {words(c)}
                </option>
              ))}
            </select>
          </label>
        )}
        <Textarea
          aria-label={confirm ? "What went wrong" : "Why it isn't a fix"}
          placeholder={confirm ? "What went wrong" : "Why it isn't a fix"}
          maxLength={500}
          value={draft.reason}
          onChange={(ev) => set({ reason: ev.target.value })}
        />
        <DialogFooter>
          <Button variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <Button
            disabled={!draft.reason.trim() || decideEscape.isPending || !pending}
            onClick={() => {
              if (!pending) return;
              const mine = session.id;
              decideEscape.mutate(
                {
                  id: pending.escape.id,
                  decision: {
                    decision: pending.decision,
                    reason: draft.reason.trim(),
                    shouldHaveCaught: confirm ? draft.check : "unknown",
                  },
                },
                { onSuccess: () => session.current(mine) && onClose() },
              );
            }}
          >
            {confirm ? "Confirm escape" : "Dismiss"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/**
 * Confirm the outside review tools that count: the ones seen on the project's recent pull
 * requests, ticked as confirmed. A tool counts only once confirmed here.
 */
export function ToolsDialog({
  projectId,
  open,
  onClose,
}: {
  projectId: string;
  open: boolean;
  onClose: () => void;
}) {
  const { confirmTools } = useVerificationActions();
  const { data, isLoading, error } = useOutsideTools(projectId, open);
  const session = useDialogSession(open ? projectId : null);
  const [stored, setPicked] = useState<{ session: number; names: string[] | null }>({
    session: 0,
    names: null,
  });
  const picked = (stored.session === session.id ? stored.names : null) ?? data?.confirmed ?? [];
  const names = [...new Set([...(data?.seen ?? []), ...(data?.confirmed ?? [])])].sort((a, b) =>
    a.localeCompare(b),
  );
  const toggle = (name: string) =>
    setPicked({
      session: session.id,
      names: picked.includes(name) ? picked.filter((n) => n !== name) : [...picked, name],
    });
  return (
    <Dialog open={open} onOpenChange={(o) => !o && onClose()}>
      <DialogContent
        className="max-h-[85vh] overflow-y-auto sm:max-w-md"
        data-testid="verification-tools"
        onCloseAutoFocus={session.onCloseAutoFocus}
      >
        <DialogHeader>
          <DialogTitle>Outside review tools</DialogTitle>
          <DialogDescription>
            Tick the bots and code scanning tools whose findings count for this project. Their
            findings are then read on every verified pull request. Only on the computer running the
            app.
          </DialogDescription>
        </DialogHeader>
        {isLoading && (
          <p className="text-sm text-muted-foreground">Reading recent pull requests…</p>
        )}
        {error && <p className="text-sm text-destructive">{error.message}</p>}
        {data && names.length === 0 && (
          <p className="text-sm text-muted-foreground">
            No bot or code scanning tool was seen on the project's recent pull requests.
          </p>
        )}
        <ul className="space-y-1 text-sm">
          {names.map((name) => (
            <li key={name}>
              <label className="flex items-center gap-2">
                <input
                  type="checkbox"
                  checked={picked.includes(name)}
                  onChange={() => toggle(name)}
                />
                {name}
              </label>
            </li>
          ))}
        </ul>
        <DialogFooter>
          <Button variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <Button
            disabled={!data || confirmTools.isPending}
            onClick={() => {
              const mine = session.id;
              confirmTools.mutate(
                { projectId, names: picked },
                { onSuccess: () => session.current(mine) && onClose() },
              );
            }}
          >
            Confirm
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
