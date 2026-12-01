import type { DashboardActionKind, DashboardItem } from "@codeden/contracts";
import { hardenDocsUrl } from "@codeden/contracts";
import { useNavigate } from "@tanstack/react-router";
import { useEffect, useRef, useState } from "react";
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
import { platform } from "@/lib/platform";
import { Acknowledgements } from "./ack-list";
import { useInDashboardDemo } from "./demo-state";
import { ScoreGauge } from "./gauge";
import { STATE_LABELS } from "./logic";
import { realTargetLine } from "./real-target";
import { useDashboardAction, useDashboardRollup } from "./use-dashboard";

/** What the confirm button says for each action. */
const GO: Partial<Record<DashboardActionKind, string>> = {
  merge: "Merge",
  retry: "Retry",
  take_recommendation: "Answer",
  approve: "Approve once",
  deny: "Deny",
  dismiss: "Dismiss",
  approve_spec: "Approve the spec",
  release_hold: "Release the hold",
  run_setup: "Run them",
  delete_sandbox: "Delete by the archive rule",
  revoke_link: "Revoke link",
};

const short = (sha: string | null | undefined) => (sha ? sha.slice(0, 12) : "unknown");

/** In the Dev preview's demo data, every confirm says first that nothing real changes. */
function DemoNote() {
  return (
    <p
      className="mb-3 rounded border border-primary/40 bg-primary/10 px-2 py-1 text-sm font-medium text-foreground"
      data-testid="demo-note"
    >
      Demo data: nothing real will change.
    </p>
  );
}

/** In a development preview that holds real projects: what real thing this acts on, first. */
function RealNote({ text }: { text: string }) {
  return (
    <p
      className="mb-3 rounded border border-destructive/50 bg-destructive/10 px-2 py-1 text-sm font-medium text-foreground"
      data-testid="real-note"
    >
      {text}
    </p>
  );
}

/**
 * Whether this page is a development preview's real data (the server runs with the Fake
 * provider, and this isn't the demo): every action there asks first and names its real target.
 */
export function useRealInDevPreview(): boolean {
  const demo = useInDashboardDemo();
  const { data } = useDashboardRollup();
  return !demo && data?.devPreview === true;
}
const NONE: ReadonlySet<string> = new Set();

/** How the merge lands, in the confirm's words. */
const METHOD_WORDS: Record<NonNullable<NonNullable<DashboardItem["pr"]>["mergeMethod"]>, string> = {
  merge: "a merge commit",
  squash: "one squashed commit",
  rebase: "its commits rebased",
};

/** What the dialog states before an action runs: exactly what will happen, to what. */
function Body({
  item,
  action,
  ticked,
  onTick,
}: {
  item: DashboardItem;
  action: DashboardActionKind;
  ticked: ReadonlySet<string>;
  onTick: (id: string, on: boolean) => void;
}) {
  const pr = item.pr;
  switch (action) {
    case "merge":
      return (
        <div className="space-y-3 text-sm" data-testid="merge-confirm">
          <p>
            Merge <strong>PR #{pr?.number}</strong> ({pr?.headBranch} into {pr?.baseBranch}) at head{" "}
            <code className="rounded bg-muted px-1 font-mono text-xs">{short(pr?.headSha)}</code> as{" "}
            <strong data-testid="merge-method">{METHOD_WORDS[pr?.mergeMethod ?? "merge"]}</strong>,
            the way this repository lands pull requests. If anything below changes before the server
            merges it (a push, a check, a review), nothing is merged.
          </p>
          <ul className="grid grid-cols-2 gap-x-4 gap-y-1 text-xs text-muted-foreground">
            <li>
              Checks: {pr?.checks.passed} of {pr?.checks.total} passed
              {pr?.checks.failed ? `, ${pr.checks.failed} failed` : ""}
              {pr?.checks.pending ? `, ${pr.checks.pending} running` : ""}
              {pr?.checks.skipped ? `, ${pr.checks.skipped} skipped` : ""}
            </li>
            <li>Review: {pr?.reviewDecision.replace("_", " ")}</li>
            <li>State: {STATE_LABELS[item.state]}</li>
            <li>Mergeable: {pr?.mergeable}</li>
          </ul>
          <div className="flex gap-4">
            <ScoreGauge kind="confidence" value={item.assessment.confidence?.value ?? null} />
            <ScoreGauge kind="risk" value={item.assessment.risk?.value ?? null} />
            <p className="flex-1 text-xs text-muted-foreground">
              The scores are advice: they decide nothing. You do.
            </p>
          </div>
          {item.mergeAcknowledgements?.length ? (
            <Acknowledgements acks={item.mergeAcknowledgements} ticked={ticked} onTick={onTick} />
          ) : null}
        </div>
      );
    case "take_recommendation":
      return (
        <div className="space-y-2 text-sm" data-testid="recommendation-confirm">
          <p className="whitespace-pre-wrap">{item.question?.text}</p>
          {/* Every option, so what is declined is in view too. */}
          <ul className="space-y-1" aria-label="The options">
            {(item.question?.options ?? []).map((option) => {
              const chosen = option === item.recommendation?.option;
              return (
                <li
                  key={option}
                  className={
                    chosen
                      ? "rounded border border-primary bg-primary/10 px-2 py-1 font-medium"
                      : "rounded border border-border px-2 py-1 text-muted-foreground"
                  }
                >
                  {option}
                  {chosen ? " — recommended, this is sent" : ""}
                </li>
              );
            })}
          </ul>
          <p className="text-xs text-muted-foreground">
            {item.recommendation?.why === "labelled"
              ? "The asker marked this option as recommended."
              : "The project manager put this option first, as its recommendation."}
          </p>
        </div>
      );
    case "approve":
    case "deny":
      return (
        <div className="space-y-2 text-sm" data-testid="approval-confirm">
          {/* What the inbox card shows: command, folder, paths, tool and input, link. */}
          <p className="whitespace-pre-wrap rounded bg-muted p-2 font-mono text-xs">
            {item.question?.text ?? item.title}
          </p>
          {item.question?.options.length ? (
            <p className="text-xs text-muted-foreground">
              The request offers: {item.question.options.join(", ")}.
            </p>
          ) : null}
          <p>{action === "approve" ? "Allow it this once." : "Refuse it; the agent is told."}</p>
        </div>
      );
    case "approve_spec":
      return (
        <p className="text-sm">
          Approve the spec of <strong>{item.title}</strong> as it stands now; the builder implements
          it. A spec revised since this page loaded is not approved. Read it first from the item's
          link.
        </p>
      );
    case "release_hold":
      return (
        <p className="text-sm">
          Take the hold label off issue #{item.refs.issueNumber}; the factory may take it up again.
          {item.need ? ` Why it was held: ${item.need}.` : ""}
        </p>
      );
    case "run_setup":
      return (
        <p className="text-sm">
          New worktrees of this project run the changed setup commands from now on.
        </p>
      );
    case "delete_sandbox":
      return (
        <p className="text-sm" data-testid="delete-sandbox-confirm">
          Delete sandbox <strong>{item.refs.sandbox?.name}</strong> by the archive rule, as Settings
          › Sandboxes does: its clone is checked first, and if it holds work that isn't pushed (or
          can't be checked) the sandbox is kept and you are told. Nothing is forced from here.
        </p>
      );
    case "revoke_link":
      return (
        <p className="text-sm" data-testid="revoke-link-confirm">
          Close the public link to this session's preview now. Anyone who has it can't reach the
          preview any more; a new link can be made later from the session, on this computer.
        </p>
      );
    default:
      return <p className="text-sm">{item.title}</p>;
  }
}

/** The confirm dialog for an action that asks first. */
export function ActionDialog({
  item,
  action,
  onClose,
}: {
  item: DashboardItem | null;
  action: DashboardActionKind | null;
  onClose: () => void;
}) {
  const run = useDashboardAction();
  const demo = useInDashboardDemo();
  const realPreview = useRealInDevPreview();
  const { data: rollup } = useDashboardRollup();
  const open = item !== null && action !== null;
  const acks = action === "merge" ? (item?.mergeAcknowledgements ?? []) : [];
  // Ticks belong to what they were given for: a new item, head state or set of reasons clears
  // them, so a reason that appears while the dialog is open is never pre-ticked.
  const tickKey = JSON.stringify([
    item?.id,
    action,
    item?.pr?.fingerprint,
    acks.map((a) => [a.id, a.reason, a.confirm, a.files ?? []]),
  ]);
  // While it closes (after its action, the item may be gone), it keeps showing what it showed
  // instead of flashing empty; nothing in it acts once it is closing.
  const lastShown = useRef<{ item: DashboardItem; action: DashboardActionKind } | null>(null);
  if (item && action) lastShown.current = { item, action };
  const view = open && item && action ? { item, action } : lastShown.current;
  // The item as the server answers now: an action it no longer offers can't be confirmed.
  const offered = !!item && !!action && item.actions.some((a) => a.kind === action);
  const [ticks, setTicks] = useState<{ key: string; ids: ReadonlySet<string> }>({
    key: "",
    ids: new Set(),
  });
  // A closed dialog forgets its ticks: opening it again asks again.
  useEffect(() => {
    if (!open) setTicks({ key: "", ids: NONE });
  }, [open]);
  const ticked = ticks.key === tickKey ? ticks.ids : NONE;
  const onTick = (id: string, on: boolean) => {
    const next = new Set(ticked);
    if (on) next.add(id);
    else next.delete(id);
    setTicks({ key: tickKey, ids: next });
  };
  const allTicked = acks.every((a) => ticked.has(a.id));
  const go = () => {
    if (!item || !action || !allTicked || !offered) return;
    run.mutate({
      itemId: item.id,
      action,
      // The head and the facts shown in this dialog: the server refuses either when it moved.
      ...(action === "merge" && item.pr?.headSha
        ? { head: item.pr.headSha, seen: item.pr.fingerprint }
        : {}),
      // Exactly the reasons acknowledged here; the server compares them with its own set.
      ...(action === "merge" && acks.length ? { acknowledged: acks.map((a) => a.id) } : {}),
      ...(action === "take_recommendation" && item.recommendation
        ? { recommendation: item.recommendation.option }
        : {}),
      ...(action === "approve_spec" && item.refs.specVersion
        ? { specVersion: item.refs.specVersion }
        : {}),
    });
    onClose();
  };
  return (
    <AlertDialog open={open} onOpenChange={(o) => !o && onClose()}>
      {/* Long request text scrolls inside the dialog; Cancel and confirm stay in reach. */}
      <AlertDialogContent className="max-h-[85vh] overflow-y-auto sm:max-w-lg">
        <AlertDialogHeader>
          <AlertDialogTitle>
            {view ? `${GO[view.action] ?? "Confirm"}: ${view.item.title}` : ""}
          </AlertDialogTitle>
          <AlertDialogDescription asChild>
            <div>
              {demo && <DemoNote />}
              {realPreview && view && (
                <RealNote
                  text={realTargetLine(
                    view.item,
                    view.action,
                    rollup?.projects.find((p) => p.projectId === view.item.projectId)?.name ?? null,
                  )}
                />
              )}
              {view && (
                <Body item={view.item} action={view.action} ticked={ticked} onTick={onTick} />
              )}
              {item && action && !offered && (
                <p className="mt-3 text-sm font-medium text-foreground" data-testid="not-offered">
                  This isn't offered for it any more
                  {item.note ? `: ${item.note.replace(/^.*?: /, "")}` : "."} Cancel and look again.
                </p>
              )}
            </div>
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel>Cancel</AlertDialogCancel>
          <AlertDialogAction
            onClick={go}
            disabled={!open || !allTicked || !offered}
            variant={
              view?.action === "deny" || view?.action === "dismiss" ? "destructive" : "default"
            }
          >
            {view ? (GO[view.action] ?? "Confirm") : "Confirm"}
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}

/** An upstream sync's "Decide": the owner's decision, as the sync rule defines it. No merge here. */
export function SyncDecisionDialog({
  item,
  onClose,
}: {
  item: DashboardItem | null;
  onClose: () => void;
}) {
  const navigate = useNavigate();
  const demo = useInDashboardDemo();
  const decision = item?.links.find((l) => l.kind === "inbox");
  return (
    <AlertDialog open={item !== null} onOpenChange={(o) => !o && onClose()}>
      <AlertDialogContent className="sm:max-w-lg" data-testid="sync-decision">
        <AlertDialogHeader>
          <AlertDialogTitle>
            Upstream sync PR #{item?.pr?.number}: the owner's decision
          </AlertDialogTitle>
          <AlertDialogDescription asChild>
            <div className="space-y-2 text-sm">
              {demo && <DemoNote />}
              <p>
                A sync is never merged from the dashboard. The second review asks the owner one
                question in CodeHarden: merge this pull request at head{" "}
                <code className="rounded bg-muted px-1 font-mono text-xs">
                  {short(item?.pr?.headSha)}
                </code>
                , yes or no. On a yes, a session merges it with the sync merge script, which checks
                the approval, the quarantine, the head and every check again.
              </p>
              <p>
                {decision
                  ? "That question is waiting in the inbox."
                  : "No decision question is waiting for this head yet: the reviews ask it once they are done."}
              </p>
            </div>
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter className="flex-wrap gap-2">
          <Button
            variant="outline"
            onClick={() =>
              platform.openExternal(
                `${hardenDocsUrl("codeharden-sync-cooldown.md")}#the-owners-decision`,
              )
            }
          >
            How a sync is decided
          </Button>
          {item?.pr && (
            <Button variant="outline" onClick={() => item.pr && platform.openExternal(item.pr.url)}>
              Open the PR
            </Button>
          )}
          {decision?.to && (
            <Button
              onClick={() => {
                onClose();
                void navigate({ href: decision.to as string });
              }}
            >
              Answer the question
            </Button>
          )}
          <AlertDialogCancel>Close</AlertDialogCancel>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
