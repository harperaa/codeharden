import type { Session } from "@codeden/contracts";
import { useMutation } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import {
  Archive,
  ArchiveRestore,
  ArrowRightLeft,
  Bot,
  ClipboardCopy,
  Copy,
  FileDown,
  GitFork,
  HardDrive,
  Maximize2,
  MoreHorizontal,
  RotateCcw,
  ScanSearch,
  Workflow,
  X,
} from "lucide-react";
import { toast } from "sonner";
import { useStartFresh } from "@/components/orchestration/start-fresh";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { useClient } from "@/lib/api";
import { copyWithFeedback } from "@/lib/copy";
import { useProject } from "@/lib/queries";
import { MARKDOWN_HINT, useSessionActions } from "@/lib/session-actions";
import { hasRightPanel } from "@/lib/session-workspace";
import { useViewport } from "@/lib/viewport";
import { getDraft, newSessionDraftKey, useComposerStore } from "@/stores/composer";
import { useLayoutStore } from "@/stores/layout";
import { useFindMenuItem } from "./find/find-menu-item";

/** A thread's ⋯ menu: everything you can do with it that isn't needed every day. */
export function ThreadMenu({ session, running }: { session: Session; running: boolean }) {
  const client = useClient();
  const workspace = useMutation({
    mutationFn: (action: "finish" | "restore" | "wake" | "pin" | "unpin") =>
      client.workspaceAction({ sessionId: session.workspace?.owner ?? session.id, action }),
    onSuccess: (r) => (r.ok ? toast.success(r.message) : toast.error(r.message)),
    onError: (e) => toast.error(e.message),
  });
  const hasWorkspace = !!(session.workspace || session.worktreePath);
  const project = useProject(session.projectId);
  const layout = useLayoutStore();
  const { phone } = useViewport();
  // Stop, archive and unarchive are shared with the sidebar's session row menu.
  const actions = useSessionActions(session);
  // The orchestrator and the PMs start over instead of being archived (§8.1).
  const fresh = useStartFresh(session, running);
  const find = useFindMenuItem(session.id);
  return (
    <>
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button
            variant="ghost"
            size="icon-sm"
            className="text-muted-foreground"
            aria-label="More"
          >
            <MoreHorizontal />
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end" className="w-60" onCloseAutoFocus={find.onCloseAutoFocus}>
          {find.item}
          {!phone && (
            <DropdownMenuItem onSelect={layout.toggleFocus}>
              <Maximize2 />
              {layout.focusMode ? "Exit focus mode" : "Focus mode"}
              <span className="ml-auto text-xs text-muted-foreground">Alt Shift F</span>
            </DropdownMenuItem>
          )}
          {session.branch && (
            <DropdownMenuItem
              onSelect={() => void copyWithFeedback(session.branch ?? "", "Branch copied")}
            >
              <Copy /> Copy branch name
            </DropdownMenuItem>
          )}
          {session.projectId && session.pr?.state === "merged" && (
            <DropdownMenuItem asChild>
              <Link
                to="/projects/$projectId/new"
                params={{ projectId: session.projectId }}
                onClick={() => {
                  if (!session.projectId) return;
                  const key = newSessionDraftKey(session.projectId),
                    store = useComposerStore.getState(),
                    current = getDraft(store, key).text;
                  store.setText(
                    key,
                    (current ? `${current}\n` : "") +
                      "Follow up on " +
                      (session.title ?? session.purpose) +
                      " (" +
                      session.pr?.url +
                      ", session " +
                      session.id +
                      "). ",
                  );
                  store.focus();
                }}
              >
                <GitFork />
                Continue from latest {project?.defaultBranch ?? "main"}
              </Link>
            </DropdownMenuItem>
          )}
          {hasWorkspace && (
            <>
              <DropdownMenuItem asChild>
                <Link to="/settings/$section" params={{ section: "storage" }}>
                  <HardDrive />
                  Storage & runners
                </Link>
              </DropdownMenuItem>
              <DropdownMenuItem
                disabled={workspace.isPending}
                onSelect={() => workspace.mutate(session.workspace?.pinned ? "unpin" : "pin")}
              >
                {session.workspace?.pinned ? "Unpin" : "Pin"} workspace
              </DropdownMenuItem>
              {session.workspace?.paused ? (
                <DropdownMenuItem onSelect={() => workspace.mutate("wake")}>
                  Resume runner
                </DropdownMenuItem>
              ) : session.worktreeRemovedAt ? (
                <DropdownMenuItem onSelect={() => workspace.mutate("restore")}>
                  Restore checkout
                </DropdownMenuItem>
              ) : (
                session.worktreePath && (
                  <DropdownMenuItem
                    disabled={workspace.isPending || session.workspace?.pinned}
                    onSelect={() => workspace.mutate("finish")}
                  >
                    Finish and release
                  </DropdownMenuItem>
                )
              )}
              <DropdownMenuSeparator />
            </>
          )}
          <DropdownMenuItem onSelect={actions.copyMarkdown}>
            <ClipboardCopy />
            <span className="flex min-w-0 flex-col">
              Copy as Markdown
              <span className="text-2xs text-muted-foreground">{MARKDOWN_HINT}</span>
            </span>
          </DropdownMenuItem>
          <DropdownMenuItem onSelect={actions.downloadMarkdown}>
            <FileDown />
            <span className="flex min-w-0 flex-col">
              Download as Markdown
              <span className="text-2xs text-muted-foreground">{MARKDOWN_HINT}</span>
            </span>
          </DropdownMenuItem>
          {hasRightPanel(session) && (
            <DropdownMenuItem onSelect={() => layout.openRightTab("details")}>
              <Bot /> Session details
            </DropdownMenuItem>
          )}
          {actions.canFork && (
            <DropdownMenuItem
              disabled={actions.forkBlocked !== null}
              title={actions.forkBlocked ?? undefined}
              onSelect={actions.fork}
            >
              <GitFork />
              <span className="flex min-w-0 flex-col">
                Fork session
                <span className="text-2xs text-muted-foreground">
                  {actions.forkBlocked ?? "Try another approach in a new worktree"}
                </span>
              </span>
            </DropdownMenuItem>
          )}
          {actions.canHandoff && (
            <DropdownMenuItem
              disabled={actions.handoffBlocked !== null}
              title={actions.handoffBlocked ?? undefined}
              onSelect={() => actions.handoff()}
            >
              <ArrowRightLeft />
              <span className="flex min-w-0 flex-col">
                Hand off…
                <span className="text-2xs text-muted-foreground">
                  {actions.handoffBlocked ?? "Continue in a new session, on any provider"}
                </span>
              </span>
            </DropdownMenuItem>
          )}
          {actions.canReview && (
            <DropdownMenuItem
              disabled={actions.reviewBlocked !== null}
              title={actions.reviewBlocked ?? undefined}
              onSelect={() => actions.review()}
            >
              <ScanSearch />
              <span className="flex min-w-0 flex-col">
                Review with another agent…
                <span className="text-2xs text-muted-foreground">
                  {actions.reviewBlocked ?? "A read-only second opinion on its changes"}
                </span>
              </span>
            </DropdownMenuItem>
          )}
          {actions.canMakeAutomation && (
            <DropdownMenuItem onSelect={actions.makeAutomation}>
              <Workflow /> Make an automation…
            </DropdownMenuItem>
          )}
          {fresh.available && (
            <>
              <DropdownMenuSeparator />
              <DropdownMenuItem
                disabled={fresh.blocked !== null}
                title={fresh.blocked ?? undefined}
                onSelect={fresh.open}
              >
                <RotateCcw />
                <span className="flex min-w-0 flex-col">
                  Start fresh…
                  <span className="text-2xs text-muted-foreground">
                    {fresh.blocked ?? "Archive this conversation and begin a new one"}
                  </span>
                </span>
              </DropdownMenuItem>
            </>
          )}
          {session.role === "agent" && (
            <>
              <DropdownMenuSeparator />
              {actions.archived ? (
                <DropdownMenuItem onSelect={actions.unarchive}>
                  <ArchiveRestore /> Unarchive
                </DropdownMenuItem>
              ) : (
                <DropdownMenuItem onSelect={actions.archive}>
                  <Archive /> Archive session
                </DropdownMenuItem>
              )}
              {/* Only while a turn runs or a question is open, like the sidebar's row menu:
                  stopping a finished session would overwrite its outcome. */}
              {actions.canStop && (
                <DropdownMenuItem variant="destructive" onSelect={actions.stop}>
                  <X /> Stop session
                </DropdownMenuItem>
              )}
            </>
          )}
        </DropdownMenuContent>
      </DropdownMenu>
      {fresh.dialog}
    </>
  );
}
