import { Sparkles } from "lucide-react";
import { useMemo } from "react";
import { BoxLoginControls } from "@/components/box-login-controls";
import { EmptyState } from "@/components/common/bits";
import { SessionComposer } from "@/components/composer/composer";
import { DevPreviewBar } from "@/components/harden/dev-preview/bar";
import { HardenComposerLock } from "@/components/harden/sandboxes/composer-lock";
import { ReadOnlyBadge } from "@/components/orchestration/role-badge";
import { ArchivedRoleNotice, isArchivedRole } from "@/components/orchestration/start-fresh";
import { Skeleton } from "@/components/ui/skeleton";
import { SessionCostChip } from "@/components/usage/session-cost";
import { statusLabel } from "@/lib/format";
import {
  useEarlierTurns,
  useProjectArchived,
  useSessionLookup,
  useTranscript,
} from "@/lib/queries";
import { checksRunning } from "@/lib/transcript/checks";
import { activeTurn } from "@/lib/transcript/reducer";
import { openFollowups } from "@/lib/transcript/timeline";
import { cn } from "@/lib/utils";
import { useFollowupsStore } from "@/stores/followups";
import { useNewSessionStore } from "@/stores/new-session";
import { FindInSession } from "./find/find-in-session";
import { useFoundItem } from "./find/use-go-to-hit";
import { FirstMessage } from "./first-message";
import { FollowupChips } from "./followup-chips";
import { McpNotice } from "./mcp-notice";
import { QueuedMessages } from "./queued-messages";
import { ThreadActions } from "./thread-actions";
import { ThreadHeader } from "./thread-header";
import { Transcript } from "./transcript";

function TranscriptSkeleton() {
  return (
    <div className="mx-auto w-full max-w-[46rem] space-y-5 px-6 pt-8">
      <Skeleton className="ml-auto h-10 w-2/3 rounded-2xl" />
      <Skeleton className="h-4 w-1/2" />
      <Skeleton className="h-4 w-5/6" />
      <Skeleton className="h-24 w-full rounded-xl" />
    </div>
  );
}

/**
 * The centre column for a session: header, transcript, follow-ups and composer.
 * `focusItemId` opens the transcript at that item instead of the end.
 */
export function ThreadView({
  sessionId,
  empty,
  header,
  focusItemId,
}: {
  sessionId: string;
  empty?: React.ReactNode;
  /** Replaces the thread's own header; gets its cost and actions (stop, panels, the ⋯ menu). */
  header?: (actions: React.ReactNode) => React.ReactNode;
  focusItemId?: string;
}) {
  // An older archived session isn't in the snapshot: it is fetched by id.
  const { session, loading } = useSessionLookup(sessionId);
  // The latest turns, reaching back to the item it opens at; earlier ones load on scroll.
  const { transcript, isLoading, error } = useTranscript(sessionId, { item: focusItemId });
  const earlier = useEarlierTurns(sessionId);
  // Find in session goes to its matches in the transcript as loaded, not through the query above.
  const found = useFoundItem(focusItemId);
  const threadId = transcript?.rootThreadId ?? session?.rootThreadId ?? null;
  const running = Boolean(transcript && threadId && activeTurn(transcript, threadId));
  const checking = Boolean(transcript && threadId && checksRunning(transcript, threadId));
  const doneFollowups = useFollowupsStore((s) => s.done[sessionId]);
  const followups = useMemo(
    () =>
      transcript && threadId
        ? openFollowups(transcript, threadId, new Set(doneFollowups ?? []))
        : [],
    [transcript, threadId, doneFollowups],
  );
  const hasItems = Boolean(
    transcript && threadId && (transcript.threads[threadId]?.itemIds.length ?? 0) > 0,
  );
  // Sent from the New session draft: shown until the transcript has the turn.
  const firstMessage = useNewSessionStore((s) => s.firstMessages[sessionId]);
  // An archived project's sessions are read-only: no follow-ups to send.
  const archived = useProjectArchived(session?.projectId);

  if (!session) {
    // Just started from the draft and not in the snapshot yet: its realtime event is on the way.
    if (firstMessage) {
      return (
        <div className="flex min-h-0 flex-1 flex-col">
          <div className="h-[var(--page-bar)] shrink-0 border-b border-border" />
          <FirstMessage input={firstMessage} status="starting" />
        </div>
      );
    }
    if (loading) {
      return (
        <div className="flex min-h-0 flex-1 flex-col">
          <div className="h-[var(--page-bar)] shrink-0 border-b border-border" />
          <TranscriptSkeleton />
        </div>
      );
    }
    return (
      <EmptyState icon={<Sparkles />} title="Session not found" className="flex-1">
        It may have been archived.
      </EmptyState>
    );
  }

  return (
    <div key={session.id} className="workspace-enter flex min-h-0 flex-1 flex-col">
      {header ? (
        header(
          <>
            {(session.status === "waiting" || session.status === "failed") && (
              <span
                className={cn(
                  "text-xs font-medium",
                  session.status === "failed" ? "text-status-failed" : "text-status-waiting",
                )}
              >
                {statusLabel[session.status]}
              </span>
            )}
            <ReadOnlyBadge className="hidden lg:inline-flex" />
            <SessionCostChip sessionId={session.id} className="hidden sm:inline-flex" />
            <ThreadActions session={session} running={running} />
          </>,
        )
      ) : (
        <ThreadHeader session={session} running={running} />
      )}
      <DevPreviewBar session={session} />
      {session.workspace?.waiting?.login && !session.workspace.paused && (
        <div className="border-b bg-muted/40 p-3">
          <BoxLoginControls
            recordId={session.workspace.waiting.login.name.replace(/^codeden-/, "")}
            sessionId={session.id}
          />
        </div>
      )}
      <McpNotice session={session} />
      <FindInSession session={session} onFound={found.onFound} />
      {error ? (
        <EmptyState icon={<Sparkles />} title="Couldn't load this session" className="flex-1">
          {error.message}
        </EmptyState>
      ) : hasItems && transcript && threadId ? (
        <Transcript
          waiting={session.status === "waiting"}
          transcript={transcript}
          threadId={threadId}
          sessionId={sessionId}
          focusItemId={found.focusItemId}
          focusTimes={found.focusTimes}
          earlier={earlier}
        />
      ) : firstMessage ? (
        <FirstMessage input={firstMessage} status={session.status} />
      ) : isLoading || !transcript || !threadId ? (
        <div className="flex-1">
          <TranscriptSkeleton />
        </div>
      ) : (
        <div className="flex min-h-0 flex-1 flex-col">{empty}</div>
      )}
      {isArchivedRole(session) ? (
        // A newer session holds the role: this conversation is read-only (§8.1).
        <ArchivedRoleNotice session={session} />
      ) : (
        <>
          {/* Shown while a turn runs too: a suggestion can be queued behind it (§7.5). */}
          {!archived && session.status !== "waiting" && (
            <FollowupChips session={session} followups={followups} />
          )}
          <QueuedMessages session={session} running={running} />
          <HardenComposerLock session={session}>
            <SessionComposer session={session} running={running} checking={checking} />
          </HardenComposerLock>
        </>
      )}
    </div>
  );
}
