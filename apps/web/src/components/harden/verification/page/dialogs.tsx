import {
  VerificationCheckName as CheckNames,
  type VerificationCheckName,
  type VerificationOpenItem,
} from "@codeden/contracts";
import { useRef, useState } from "react";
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
import { Textarea } from "@/components/ui/textarea";
import { PrChecks } from "./checks-list";
import { SizeAllowedList } from "./size-allowed-list";
import { dur, usd, useVerificationActions, useVerificationPrRuns, words } from "./use-verification";

/**
 * One opening of a dialog, for what it shows (`key`, null while closed). A new key starts a new
 * session: the form starts empty, a request sent in an earlier session doesn't close this one,
 * and the element that had focus when it opened gets it back when it closes (the dialogs open
 * from a button, not from a dialog trigger, so nothing else returns it).
 */
export function useDialogSession(key: string | null) {
  const id = useRef(0);
  const shown = useRef<string | null>(null);
  const opener = useRef<HTMLElement | null>(null);
  if (key !== shown.current) {
    shown.current = key;
    if (key !== null) {
      id.current += 1;
      opener.current =
        document.activeElement instanceof HTMLElement ? document.activeElement : null;
    }
  }
  return {
    id: id.current,
    /** Whether `session` is still the one shown. */
    current: (session: number) => shown.current !== null && id.current === session,
    onCloseAutoFocus: (event: Event) => {
      const el = opener.current;
      if (el?.isConnected) {
        event.preventDefault();
        el.focus();
      }
    },
  };
}

/**
 * Accept: a person takes a head that didn't pass, with why. Recorded as an override; the server
 * takes it only from the computer running the app, as a Dashboard merge.
 */
export function AcceptDialog({
  projectId,
  item,
  onClose,
}: {
  projectId: string;
  item: VerificationOpenItem | null;
  onClose: () => void;
}) {
  const { accept } = useVerificationActions();
  const session = useDialogSession(item ? `${item.prNumber}:${item.headSha}` : null);
  const [draft, setDraft] = useState({ session: 0, reason: "" });
  const reason = draft.session === session.id ? draft.reason : "";
  const setReason = (value: string) => setDraft({ session: session.id, reason: value });
  const open = item !== null;
  return (
    <Dialog open={open} onOpenChange={(o) => !o && onClose()}>
      <DialogContent
        className="sm:max-w-md"
        data-testid="verification-accept"
        onCloseAutoFocus={session.onCloseAutoFocus}
      >
        <DialogHeader>
          <DialogTitle>Accept #{item?.prNumber}</DialogTitle>
          <DialogDescription>
            Records that you accept head {item?.headSha.slice(0, 7)} although{" "}
            {item?.failures.length
              ? item.failures.map((f) => words(f.check)).join(", ")
              : "its checks"}{" "}
            didn't pass. It changes nothing on GitHub, and only works on the computer running the
            app.
          </DialogDescription>
        </DialogHeader>
        <Textarea
          aria-label="Why you accept it"
          placeholder="Why you accept it"
          maxLength={500}
          value={reason}
          onChange={(e) => setReason(e.target.value)}
        />
        <DialogFooter>
          <Button variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <Button
            disabled={!reason.trim() || accept.isPending || !item}
            onClick={() => {
              if (!item) return;
              const mine = session.id;
              accept.mutate(
                {
                  projectId,
                  prNumber: item.prNumber,
                  headSha: item.headSha,
                  reason: reason.trim(),
                },
                { onSuccess: () => session.current(mine) && onClose() },
              );
            }}
          >
            Accept
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/** Record a problem found after a verified pull request merged. */
export function EscapeDialog({
  projectId,
  open,
  onClose,
}: {
  projectId: string;
  open: boolean;
  onClose: () => void;
}) {
  const { recordEscape } = useVerificationActions();
  const session = useDialogSession(open ? projectId : null);
  const empty = { session: session.id, pr: "", check: "unknown" as const, note: "" };
  const [stored, setDraft] = useState<{
    session: number;
    pr: string;
    check: VerificationCheckName | "unknown";
    note: string;
  }>(empty);
  const draft = stored.session === session.id ? stored : empty;
  const set = (change: Partial<typeof draft>) => setDraft({ ...draft, ...change });
  const { pr, check, note } = draft;
  const number = Number(pr);
  const valid = Number.isInteger(number) && number > 0 && note.trim().length > 0;
  return (
    <Dialog open={open} onOpenChange={(o) => !o && onClose()}>
      <DialogContent
        className="sm:max-w-md"
        data-testid="verification-escape"
        onCloseAutoFocus={session.onCloseAutoFocus}
      >
        <DialogHeader>
          <DialogTitle>Record an escape</DialogTitle>
          <DialogDescription>
            A problem found after a verified pull request merged. It counts against the check that
            should have caught it.
          </DialogDescription>
        </DialogHeader>
        <Input
          aria-label="Pull request number"
          placeholder="Pull request number"
          inputMode="numeric"
          value={pr}
          onChange={(e) => set({ pr: e.target.value.replace(/\D/g, "") })}
        />
        <label className="flex items-center gap-2 text-sm">
          Should have caught it
          <select
            className="rounded-md border border-input bg-transparent px-2 py-1 text-sm"
            value={check}
            onChange={(e) => set({ check: e.target.value as VerificationCheckName | "unknown" })}
          >
            <option value="unknown">not sure</option>
            {CheckNames.options.map((c) => (
              <option key={c} value={c}>
                {words(c)}
              </option>
            ))}
          </select>
        </label>
        <Textarea
          aria-label="What went wrong"
          placeholder="What went wrong"
          maxLength={500}
          value={note}
          onChange={(e) => set({ note: e.target.value })}
        />
        <DialogFooter>
          <Button variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <Button
            disabled={!valid || recordEscape.isPending}
            onClick={() => {
              const mine = session.id;
              recordEscape.mutate(
                {
                  projectId,
                  prNumber: number,
                  shouldHaveCaught: check,
                  cause: "other",
                  note: note.trim(),
                },
                { onSuccess: () => session.current(mine) && onClose() },
              );
            }}
          >
            Record
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/** A pull request's runs: each head, each check with its time, cost, result and cause. */
export function RunsDialog({
  projectId,
  prNumber,
  onClose,
}: {
  projectId: string;
  prNumber: number | null;
  onClose: () => void;
}) {
  const { data, isLoading, error } = useVerificationPrRuns(projectId, prNumber);
  const session = useDialogSession(prNumber === null ? null : String(prNumber));
  return (
    <Dialog open={prNumber !== null} onOpenChange={(o) => !o && onClose()}>
      <DialogContent
        className="max-h-[85vh] overflow-y-auto sm:max-w-2xl"
        data-testid="verification-runs"
        onCloseAutoFocus={session.onCloseAutoFocus}
      >
        <DialogHeader>
          <DialogTitle>Runs of #{prNumber}</DialogTitle>
          <DialogDescription>
            Every check GitHub reports on its head, then each head that was verified, oldest first.
          </DialogDescription>
        </DialogHeader>
        {isLoading && <p className="text-sm text-muted-foreground">Loading…</p>}
        {error && <p className="text-sm text-destructive">{error.message}</p>}
        {data?.runs.length === 0 && (
          <p className="text-sm text-muted-foreground">No run of this pull request is recorded.</p>
        )}
        {prNumber !== null && <PrChecks projectId={projectId} prNumber={prNumber} />}
        {data && <SizeAllowedList list={data.sizeAllowances} />}
        {data?.runs.map(({ run, checks, fixes }) => (
          <section key={run.id} className="space-y-1 border-t border-border pt-2 text-xs">
            <h3 className="font-medium">
              {run.headSha?.slice(0, 7)} · {words(run.state)} · {words(run.trigger)}
              {run.origin === "factory" &&
                run.factoryStage &&
                ` (stage ${words(run.factoryStage)})`}
              {fixes.length > 0 && ` · ${fixes.length} fix round${fixes.length === 1 ? "" : "s"}`}
            </h3>
            <table className="w-full">
              <tbody>
                {checks.map((c) => (
                  <tr key={c.id} className="border-b border-border/40">
                    <td className="py-0.5 pr-2">{words(c.check)}</td>
                    <td className="pr-2">{c.state}</td>
                    <td className="pr-2 text-muted-foreground">{c.cause ? words(c.cause) : ""}</td>
                    <td
                      className="pr-2 tabular-nums"
                      title={
                        c.durationApproximate
                          ? "Approximate: from the factory's check times, not timed by verification"
                          : undefined
                      }
                    >
                      {c.durationApproximate ? "≈" : ""}
                      {dur(c.durationMs)}
                    </td>
                    <td className="pr-2 tabular-nums">
                      {c.costUsd === null ? "" : usd(c.costUsd)}
                    </td>
                    <td className="text-muted-foreground">
                      {c.reused
                        ? `reused from ${c.reused.fromRunId.slice(0, 6)}`
                        : words(c.actor.kind)}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </section>
        ))}
        {data && data.preflights.length > 0 && (
          <section className="space-y-1 border-t border-border pt-2 text-xs">
            <h3 className="font-medium">Before the pull request</h3>
            <ul data-testid="verification-preflights">
              {data.preflights.map(({ run, checks }) => {
                const failed = checks.filter((c) => c.state === "fail").map((c) => words(c.check));
                return (
                  <li key={run.id}>
                    Preflight {new Date(run.startedAt).toLocaleString()} ·{" "}
                    {failed.length
                      ? `failed: ${failed.join(", ")}`
                      : run.state === "passed"
                        ? "passed"
                        : words(run.state)}
                  </li>
                );
              })}
            </ul>
          </section>
        )}
      </DialogContent>
    </Dialog>
  );
}
