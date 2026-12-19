import {
  ReasoningEffort,
  type VerificationClassReviewer,
  type VerificationReviewByClass,
  VerificationReviewClass,
} from "@codeden/contracts";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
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
import { Input } from "@/components/ui/input";
import { useClient } from "@/lib/api";
import { useDialogSession } from "./dialogs";
import { Row } from "./project-block";
import { verificationKey, words } from "./use-verification";

/**
 * The reviewer per change class (phase 4b, `docs/codeharden-verification-mode.md`): a model and a
 * reasoning effort for `docs_only`, `small` and `ordinary` changes. A sensitive change always
 * gets the factory's reviewer, and every class is judged by the same checks. Only on the computer
 * running the app (the server refuses it from another device).
 */

const CLASSES = VerificationReviewClass.options;

function reviewerText(c: VerificationClassReviewer | undefined): string {
  if (!c || (c.model === null && c.effort === null)) return "factory's";
  return [c.model ?? "factory's model", c.effort ? `${c.effort} effort` : null]
    .filter(Boolean)
    .join(", ");
}

/** One line per class, as the project's row shows it. */
export function reviewByClassText(byClass: VerificationReviewByClass): string {
  return [
    ...CLASSES.map((c) => `${words(c)}: ${reviewerText(byClass[c])}`),
    "sensitive: factory's",
  ].join(" · ");
}

function useReviewByClass(projectId: string) {
  const client = useClient();
  const queryClient = useQueryClient();
  const key = [...verificationKey, "reviewers", projectId];
  const view = useQuery({
    queryKey: key,
    queryFn: () => client.dashboard.verificationMode(projectId),
    retry: false,
  });
  const save = useMutation({
    mutationFn: (byClass: VerificationReviewByClass) =>
      client.dashboard.setVerificationReviewByClass(projectId, byClass),
    onSuccess: (next) => {
      queryClient.setQueryData(key, next);
      void queryClient.invalidateQueries({ queryKey: ["harden-verification-mode", projectId] });
      toast.success("Reviewers saved.");
    },
    onError: (error: Error) => toast.error("Reviewers not saved", { description: error.message }),
  });
  return { view, save };
}

/** The project's "Reviewer" row: each class's reviewer, and the form to change them. */
export function ReviewerRow({ projectId }: { projectId: string }) {
  const [open, setOpen] = useState(false);
  const { view } = useReviewByClass(projectId);
  const byClass = view.data?.reviewByClass ?? {};
  return (
    <Row label="Reviewer">
      <div className="flex flex-wrap items-center gap-2" data-testid="verification-reviewers">
        <span>{view.data ? reviewByClassText(byClass) : "–"}</span>
        <Button size="xs" variant="ghost" disabled={!view.data} onClick={() => setOpen(true)}>
          Set reviewers…
        </Button>
      </div>
      <ReviewerDialog
        projectId={projectId}
        stored={byClass}
        open={open}
        onClose={() => setOpen(false)}
      />
    </Row>
  );
}

type Draft = Record<(typeof CLASSES)[number], { model: string; effort: string }>;

const draftOf = (byClass: VerificationReviewByClass): Draft =>
  Object.fromEntries(
    CLASSES.map((c) => [c, { model: byClass[c]?.model ?? "", effort: byClass[c]?.effort ?? "" }]),
  ) as Draft;

/** The draft as the server takes it: a class with nothing set has no entry. */
function byClassOf(draft: Draft): VerificationReviewByClass {
  const out: VerificationReviewByClass = {};
  for (const c of CLASSES) {
    const model = draft[c].model.trim() || null;
    const effort = ReasoningEffort.safeParse(draft[c].effort);
    const entry = { model, effort: effort.success ? effort.data : null };
    if (entry.model !== null || entry.effort !== null) out[c] = entry;
  }
  return out;
}

function ReviewerDialog({
  projectId,
  stored,
  open,
  onClose,
}: {
  projectId: string;
  stored: VerificationReviewByClass;
  open: boolean;
  onClose: () => void;
}) {
  const { save } = useReviewByClass(projectId);
  const session = useDialogSession(open ? projectId : null);
  const [kept, setKept] = useState<{ session: number; draft: Draft } | null>(null);
  const draft = kept?.session === session.id ? kept.draft : draftOf(stored);
  const set = (c: (typeof CLASSES)[number], change: Partial<Draft[typeof c]>) =>
    setKept({ session: session.id, draft: { ...draft, [c]: { ...draft[c], ...change } } });
  return (
    <Dialog open={open} onOpenChange={(o) => !o && onClose()}>
      <DialogContent
        className="sm:max-w-lg"
        data-testid="verification-reviewer-dialog"
        onCloseAutoFocus={session.onCloseAutoFocus}
      >
        <DialogHeader>
          <DialogTitle>Reviewer by change class</DialogTitle>
          <DialogDescription>
            The model and reasoning effort of the reviewer for each class of change. Empty keeps the
            factory's reviewer. A sensitive change always gets the factory's reviewer, and every
            class is judged by the same checks. Only on the computer running the app.
          </DialogDescription>
        </DialogHeader>
        <table className="w-full text-sm">
          <tbody>
            {CLASSES.map((c) => (
              <tr key={c}>
                <td className="py-1 pr-2 text-muted-foreground">{words(c)}</td>
                <td className="py-1 pr-2">
                  <Input
                    aria-label={`${words(c)} model`}
                    placeholder="factory's model"
                    maxLength={200}
                    value={draft[c].model}
                    onChange={(e) => set(c, { model: e.target.value })}
                  />
                </td>
                <td className="py-1">
                  <select
                    aria-label={`${words(c)} effort`}
                    className="rounded-md border border-input bg-transparent px-2 py-1 text-sm"
                    value={draft[c].effort}
                    onChange={(e) => set(c, { effort: e.target.value })}
                  >
                    <option value="">default effort</option>
                    {ReasoningEffort.options.map((e) => (
                      <option key={e} value={e}>
                        {e}
                      </option>
                    ))}
                  </select>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
        <DialogFooter>
          <Button variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <Button
            disabled={save.isPending}
            onClick={() => {
              const mine = session.id;
              save.mutate(byClassOf(draft), {
                onSuccess: () => session.current(mine) && onClose(),
              });
            }}
          >
            Save
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
