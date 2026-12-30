import type { ForkOrigin, Session } from "@codeden/contracts";
import { Link } from "@tanstack/react-router";
import { ArrowRightLeft, Bot, GitBranch, GitFork, HardDrive, ScanSearch } from "lucide-react";
import { memo } from "react";
import { StatusDot } from "@/components/common/status-dot";
import { SandboxChip } from "@/components/harden/sandboxes/sandbox-chip";
import { ReadOnlyBadge } from "@/components/orchestration/role-badge";
import { MobileNavButton } from "@/components/shell/mobile-nav";
import { SessionCostChip } from "@/components/usage/session-cost";
import { forkOriginLabel, isHandoff, isReview } from "@/lib/fork-origin";
import { statusLabel, statusTone } from "@/lib/format";
import { useProject, useSession } from "@/lib/queries";
import { cn } from "@/lib/utils";
import { SessionGithubBadges } from "./session-github-badges";
import { ThreadActions } from "./thread-actions";

const fact =
  "inline-flex min-w-0 max-w-52 items-center gap-1.5 text-xs text-muted-foreground [&_svg]:size-3.5 [&_svg]:shrink-0";

/** Where a forked, handed-off or reviewing session came from, linking to the source session. */
function ForkedFrom({ origin, className }: { origin: ForkOrigin; className?: string }) {
  const source = useSession(origin.sessionId);
  const title = source ? (source.title ?? source.purpose) : "another session";
  const label = forkOriginLabel(origin);
  return (
    <Link
      to="/sessions/$sessionId"
      params={{ sessionId: origin.sessionId }}
      title={`${label.from} ${title}`}
      className={cn(fact, "hover:text-foreground", className)}
    >
      {isReview(origin) ? <ScanSearch /> : isHandoff(origin) ? <ArrowRightLeft /> : <GitFork />}
      <span className="truncate">
        {label.chip} {title}
      </span>
    </Link>
  );
}

/**
 * Where the session's workspace is, only when that is worth knowing: it runs somewhere other than
 * this computer, or its checkout is paused or was released.
 */
function workspaceNote(session: Session): string | null {
  const w = session.workspace;
  const state = w?.dormant
    ? "On demand"
    : w?.paused
      ? "Paused"
      : session.worktreeRemovedAt
        ? "Checkout released"
        : null;
  const remote = w && w.backend !== "local" ? w.backend : null;
  return [remote, state].filter(Boolean).join(", ") || null;
}

/**
 * Top bar of a thread: where it is, its title and its state, then what you can do. The status is
 * spelled out only when it needs you (waiting, failed) or the session is archived; the dot says
 * the rest. Facts about the session (worktree, model, permissions, context) are in Session
 * details and under the message box, so the bar repeats only the branch, the issue or pull
 * request, and the cost, as room allows.
 */
export const ThreadHeader = memo(function ThreadHeader({
  session,
  running,
}: {
  session: Session;
  running: boolean;
}) {
  const project = useProject(session.projectId);
  const tone = statusTone[session.status];
  const loud = tone === "waiting" || tone === "failed" || Boolean(session.archivedAt);
  const note = workspaceNote(session);
  const waiting = session.workspace?.waiting;
  const title =
    session.role === "orchestrator"
      ? "Orchestrator"
      : session.role === "pm"
        ? "Project manager"
        : (session.title ?? session.purpose);

  return (
    <header className="@container flex h-[var(--page-bar)] shrink-0 items-center gap-3 border-b border-border px-4 sm:px-5">
      <MobileNavButton />
      <div className="flex min-w-0 shrink items-center gap-2">
        {project && session.role !== "orchestrator" && (
          <span className="hidden shrink-0 items-center gap-2 text-[13px] text-muted-foreground @[48rem]:flex">
            <Link
              to="/projects/$projectId"
              params={{ projectId: project.id }}
              className="hover:text-foreground"
            >
              {project.name}
            </Link>
            <span className="text-muted-foreground/50" aria-hidden>
              /
            </span>
          </span>
        )}
        {session.role === "agent" ? (
          <span title={statusLabel[session.status]} className="flex">
            <StatusDot status={session.status} />
          </span>
        ) : (
          <Bot
            data-role={session.role}
            className="size-4 shrink-0 text-muted-foreground"
            aria-hidden
          />
        )}
        <h1 title={title} className="min-w-0 truncate text-[15px] font-semibold tracking-tight">
          {title}
        </h1>
        {loud && (
          <span
            className={cn(
              "shrink-0 text-xs font-medium",
              tone === "waiting"
                ? "text-status-waiting"
                : tone === "failed"
                  ? "text-status-failed"
                  : "text-muted-foreground",
            )}
          >
            {session.archivedAt ? "Archived" : statusLabel[session.status]}
          </span>
        )}
      </div>

      <div className="hidden min-w-0 shrink items-center gap-3.5 overflow-hidden @[40rem]:flex">
        {waiting && (
          <Link
            to="/settings/$section"
            params={{ section: "storage" }}
            className="truncate text-xs text-status-waiting"
            title={waiting.reason}
          >
            {waiting.reason}
          </Link>
        )}
        {note && (
          <Link
            className={cn(fact, "shrink-0 hover:text-foreground")}
            to="/settings/$section"
            params={{ section: "storage" }}
          >
            <HardDrive /> {note}
          </Link>
        )}
        <SessionGithubBadges session={session} className="inline-flex shrink-0" />
        {session.forkedFrom && (
          <ForkedFrom origin={session.forkedFrom} className="hidden @[52rem]:inline-flex" />
        )}
        {session.branch && (
          <span
            className={cn(fact, "hidden @[60rem]:inline-flex")}
            title={`Branch ${session.branch}, from ${session.baseBranch ?? "main"}`}
          >
            <GitBranch />
            <span className="truncate">{session.branch}</span>
          </span>
        )}
        <SessionCostChip sessionId={session.id} className="hidden @[46rem]:inline-flex" />
        <SandboxChip session={session} className="hidden @[40rem]:inline-flex" />
        {/* Agents show their permissions under the message box; the PM and the orchestrator
            have no permission picker there, so their read-only badge stays. */}
        {session.role !== "agent" && <ReadOnlyBadge />}
      </div>

      <div className="ml-auto flex shrink-0">
        <ThreadActions session={session} running={running} />
      </div>
    </header>
  );
});
