import {
  VERIFICATION_LOCAL_VITEST_SUGGESTION,
  type VerificationLocalTests,
  VerificationLocalTestsInput,
} from "@codeden/contracts";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useId, useState } from "react";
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
import { verificationKey } from "./use-verification";

/**
 * The project's local test commands (phase 4b, `docs/codeharden-verification-mode.md`, "Local
 * tests"): off until a person confirms them here, on the computer running the app. The Vitest
 * suggestion only fills the form; nothing is stored until **Confirm**. Nothing reads a command
 * from the repository, and no agent can set one.
 */

/** The row's text: off, or the confirmed commands. */
export function localTestsText(t: VerificationLocalTests): string {
  if (!t.test) return "off";
  return t.testRelated ? `${t.test} · related: ${t.testRelated}` : t.test;
}

function useLocalTests(projectId: string) {
  const client = useClient();
  const queryClient = useQueryClient();
  // The same query as the Reviewer row: one read of the project's settings.
  const key = [...verificationKey, "reviewers", projectId];
  const view = useQuery({
    queryKey: key,
    queryFn: () => client.dashboard.verificationMode(projectId),
    retry: false,
  });
  const save = useMutation({
    mutationFn: (tests: VerificationLocalTestsInput) =>
      client.dashboard.setVerificationLocalTests(projectId, tests),
    onSuccess: (next) => {
      queryClient.setQueryData(key, next);
      toast.success(next.localTests.test ? "Local tests confirmed." : "Local tests off.");
    },
    onError: (error: Error) => toast.error("Local tests not saved", { description: error.message }),
  });
  return { view, save };
}

/** The project's "Local tests" row: the confirmed commands, and the form to confirm them. */
export function LocalTestsRow({ projectId }: { projectId: string }) {
  const [open, setOpen] = useState(false);
  const { view } = useLocalTests(projectId);
  const stored = view.data?.localTests ?? { test: null, testRelated: null, confirmedAt: null };
  return (
    <Row label="Local tests">
      <div className="flex flex-wrap items-center gap-2" data-testid="verification-local-tests">
        <span className="font-mono text-xs">{view.data ? localTestsText(stored) : "–"}</span>
        <Button size="xs" variant="ghost" disabled={!view.data} onClick={() => setOpen(true)}>
          Set commands…
        </Button>
      </div>
      <LocalTestsDialog
        projectId={projectId}
        stored={stored}
        open={open}
        onClose={() => setOpen(false)}
      />
    </Row>
  );
}

interface Draft {
  test: string;
  testRelated: string;
}

function LocalTestsDialog({
  projectId,
  stored,
  open,
  onClose,
}: {
  projectId: string;
  stored: VerificationLocalTests;
  open: boolean;
  onClose: () => void;
}) {
  const { save } = useLocalTests(projectId);
  const ids = useId();
  const session = useDialogSession(open ? projectId : null);
  const [kept, setKept] = useState<{ session: number; draft: Draft } | null>(null);
  const draft: Draft =
    kept?.session === session.id
      ? kept.draft
      : { test: stored.test ?? "", testRelated: stored.testRelated ?? "" };
  const set = (change: Partial<Draft>) =>
    setKept({ session: session.id, draft: { ...draft, ...change } });
  const parsed = VerificationLocalTestsInput.safeParse({
    test: draft.test.trim() || null,
    testRelated: draft.testRelated.trim() || null,
  });
  const problem = parsed.success ? null : (parsed.error.issues[0]?.message ?? "Not valid");
  const submit = (tests: VerificationLocalTestsInput) => {
    const mine = session.id;
    save.mutate(tests, { onSuccess: () => session.current(mine) && onClose() });
  };
  return (
    <Dialog open={open} onOpenChange={(o) => !o && onClose()}>
      <DialogContent
        className="sm:max-w-lg"
        data-testid="verification-local-tests-dialog"
        onCloseAutoFocus={session.onCloseAutoFocus}
      >
        <DialogHeader>
          <DialogTitle>Local test commands</DialogTitle>
          <DialogDescription>
            Verification runs these on each pull request head that one of this project's sessions
            opened, in a checkout of that commit made for the tests: on this computer, or in the
            review session's sandbox for a sandboxed project. They run without a shell; the
            related-tests command gets the changed files in place of <code>{"{files}"}</code>. A
            failed run is retried once for its failing files, and a pass on the retry is recorded as
            flaky. Only on the computer running the app.
          </DialogDescription>
        </DialogHeader>
        <div className="space-y-2 text-sm">
          <div className="space-y-1">
            <label htmlFor={`${ids}-test`} className="block text-muted-foreground">
              Whole suite
            </label>
            <Input
              id={`${ids}-test`}
              aria-label="Whole suite command"
              placeholder={VERIFICATION_LOCAL_VITEST_SUGGESTION.test}
              maxLength={500}
              value={draft.test}
              onChange={(e) => set({ test: e.target.value })}
            />
          </div>
          <div className="space-y-1">
            <label htmlFor={`${ids}-related`} className="block text-muted-foreground">
              Related tests (optional)
            </label>
            <Input
              id={`${ids}-related`}
              aria-label="Related tests command"
              placeholder={VERIFICATION_LOCAL_VITEST_SUGGESTION.testRelated}
              maxLength={500}
              value={draft.testRelated}
              onChange={(e) => set({ testRelated: e.target.value })}
            />
          </div>
          <Button
            size="xs"
            variant="ghost"
            onClick={() =>
              set({
                test: VERIFICATION_LOCAL_VITEST_SUGGESTION.test,
                testRelated: VERIFICATION_LOCAL_VITEST_SUGGESTION.testRelated,
              })
            }
          >
            Fill in the Vitest suggestion
          </Button>
          {problem && draft.test.trim() !== "" && (
            <p className="text-destructive text-xs" role="alert">
              {problem}
            </p>
          )}
        </div>
        <DialogFooter>
          {stored.test && (
            <Button
              variant="ghost"
              disabled={save.isPending}
              onClick={() => submit({ test: null, testRelated: null })}
            >
              Turn off
            </Button>
          )}
          <Button variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <Button
            disabled={save.isPending || !parsed.success || !parsed.data.test}
            onClick={() => parsed.success && submit(parsed.data)}
          >
            Confirm
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
