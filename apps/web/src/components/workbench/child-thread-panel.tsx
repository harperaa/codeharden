import { Bot, Loader2 } from "lucide-react";
import { Transcript } from "@/components/thread/transcript";
import { Button } from "@/components/ui/button";
import { useTranscriptsStore } from "@/stores/transcripts";
import { useSubagentThread } from "./use-subagent-thread";

/**
 * A subagent's child thread, shown beside its parent (§7.3); `focusItemId` (a search hit)
 * opens it at that item. With either that or `itemId` (the subagent's own item) the thread is
 * loaded first when the turn that started it isn't.
 */
export function ChildThreadPanel({
  sessionId,
  threadId,
  focusItemId,
  itemId,
}: {
  sessionId: string;
  threadId: string;
  focusItemId?: string;
  itemId?: string;
}) {
  const transcript = useTranscriptsStore((s) => s.byId[sessionId]);
  const { loading, error, retry } = useSubagentThread(sessionId, itemId ?? focusItemId);
  const thread = transcript?.threads[threadId];
  if (error) {
    return (
      <div className="space-y-2 p-4 text-2xs" role="alert">
        <p className="text-status-failed">Couldn't load this subagent: {error.message}</p>
        <Button size="xs" variant="secondary" onClick={retry}>
          Try again
        </Button>
      </div>
    );
  }
  if (loading || !transcript) {
    return (
      <p className="flex items-center gap-1.5 p-4 text-2xs text-muted-foreground" role="status">
        <Loader2 className="size-3 animate-spin" /> Loading the subagent's thread…
      </p>
    );
  }
  if (!thread) {
    return (
      <p className="p-4 text-2xs text-muted-foreground">Nothing recorded for this subagent yet.</p>
    );
  }
  return (
    <div className="flex h-full flex-col">
      <div className="flex items-center gap-2 border-b border-border px-4 py-2.5">
        <span className="flex size-6 items-center justify-center rounded-md bg-chart-4/12 text-chart-4">
          <Bot className="size-3.5" />
        </span>
        <div className="min-w-0">
          <div className="truncate text-[13px] font-medium">{thread.title ?? "Subagent"}</div>
          {thread.agentType && (
            <div className="font-mono text-3xs text-muted-foreground">{thread.agentType}</div>
          )}
        </div>
      </div>
      <Transcript
        transcript={transcript}
        threadId={threadId}
        sessionId={sessionId}
        focusItemId={focusItemId}
        contentClassName="max-w-none px-4 pt-4"
      />
    </div>
  );
}
