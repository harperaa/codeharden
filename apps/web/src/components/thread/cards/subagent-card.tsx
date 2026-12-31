import type { ItemOf } from "@codeden/contracts";
import { ArrowUpRight, Bot } from "lucide-react";
import { subagentState, threadInterrupted } from "@/lib/transcript/subagents";
import { cn } from "@/lib/utils";
import { useLayoutStore } from "@/stores/layout";
import { useTranscriptsStore } from "@/stores/transcripts";
import {
  SubagentStateIcon,
  SubagentTypePill,
  subagentStateLabel,
  useChildActivity,
  useSubagentFigures,
} from "./subagent-run";

/**
 * Compact subagent card with live status and, once finished, what it cost and the tokens,
 * tool calls and duration its provider reported; opens the child thread in the right panel
 * (§7.3). Session details lists the same runs (`workbench/subagents-section.tsx`).
 */
export function SubagentCard({ item, sessionId }: { item: ItemOf<"subagent">; sessionId: string }) {
  const openChild = useLayoutStore((s) => s.openChildThread);
  const { line, steps } = useChildActivity(sessionId, item.childThreadId);
  const interrupted = useTranscriptsStore((s) =>
    threadInterrupted(s.byId[sessionId], item.childThreadId),
  );
  const state = subagentState(item.status, interrupted);
  const { figures, title } = useSubagentFigures(sessionId, item, state);
  const running = state === "running";

  return (
    <button
      type="button"
      onClick={() => openChild(sessionId, item.childThreadId)}
      className="group flex w-full items-start gap-3 rounded-xl border border-border bg-card px-3.5 py-3 text-left transition-colors hover:border-primary/30 hover:bg-card/80"
    >
      <span className="relative mt-0.5 flex size-8 shrink-0 items-center justify-center rounded-lg bg-chart-4/12 text-chart-4">
        <Bot className="size-4" />
        {running && (
          <span className="absolute -top-0.5 -right-0.5 size-2.5 rounded-full border-2 border-card bg-status-running" />
        )}
      </span>
      <span className="min-w-0 flex-1">
        <span className="flex items-center gap-2">
          <span className="min-w-0 truncate text-[13px] font-medium">
            {item.description ?? "Subagent"}
          </span>
          <SubagentTypePill type={item.agentType} />
        </span>
        <span className="mt-1 flex items-center gap-1.5 text-2xs text-muted-foreground">
          <SubagentStateIcon state={state} />
          <span className={cn("truncate", running && "text-shine")}>
            {running ? (line ?? "Starting…") : (item.summary ?? subagentStateLabel[state])}
          </span>
          {figures.length > 0 ? (
            <span
              data-testid="subagent-figures"
              className="shrink-0 text-muted-foreground tabular-nums"
              title={title}
            >
              · {figures.join(" · ")}
            </span>
          ) : (
            steps > 0 && (
              <span className="shrink-0 text-muted-foreground tabular-nums">· {steps} steps</span>
            )
          )}
        </span>
      </span>
      <span className="flex shrink-0 items-center gap-1 self-center text-2xs text-muted-foreground transition-colors group-hover:text-foreground">
        Open <ArrowUpRight className="size-3.5" />
      </span>
    </button>
  );
}
