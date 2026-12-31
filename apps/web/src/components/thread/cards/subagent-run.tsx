import type { ItemOf } from "@codeden/contracts";
import { CheckCircle2, CircleSlash, Loader2, XCircle } from "lucide-react";
import { useShallow } from "zustand/react/shallow";
import { subagentCostLines, subagentCostText } from "@/components/usage/format";
import { useSubagentCost } from "@/components/usage/subagent-cost";
import { subagentStatsParts, subagentStatsTitle } from "@/lib/format";
import { threadItems } from "@/lib/transcript/reducer";
import type { SubagentState } from "@/lib/transcript/subagents";
import { useTranscriptsStore } from "@/stores/transcripts";
import { entryLabel } from "../work/tool-meta";

// What a subagent's card and its row in Session details both show (§7.3), so they can't differ.

/** Latest activity line of the child thread, for the live status. */
export function useChildActivity(
  sessionId: string,
  threadId: string,
): { line: string | null; steps: number } {
  return useTranscriptsStore(
    useShallow((s) => {
      const t = s.byId[sessionId];
      if (!t) return { line: null, steps: 0 };
      const items = threadItems(t, threadId);
      const last = items.at(-1)?.item;
      let line: string | null = null;
      if (last?.kind === "assistant_message") line = last.text.split(/(?<=[.!?])\s/)[0] ?? null;
      else if (last?.kind === "tool_call" || last?.kind === "reasoning") {
        const l = entryLabel(last);
        line = [l.verb, l.target].filter(Boolean).join(" ");
      }
      return { line, steps: items.length };
    }),
  );
}

/**
 * What an ended run cost and used, only what its provider reported, with the unrounded figures
 * and the cost per model for a tooltip; no figures while it runs.
 */
export function useSubagentFigures(
  sessionId: string,
  item: ItemOf<"subagent">,
  state: SubagentState,
): { figures: string[]; title: string } {
  const { cost, billing } = useSubagentCost(sessionId, item);
  const costText = subagentCostText(cost);
  const figures =
    state === "running" ? [] : [...(costText ? [costText] : []), ...subagentStatsParts(item.stats)];
  const title = [...subagentCostLines(cost, billing), subagentStatsTitle(item.stats)]
    .filter(Boolean)
    .join("\n");
  return { figures, title };
}

export const subagentStateLabel: Record<SubagentState, string> = {
  running: "Running",
  finished: "Finished",
  failed: "Failed",
  stopped: "Stopped",
};

export function SubagentStateIcon({ state }: { state: SubagentState }) {
  switch (state) {
    case "running":
      return <Loader2 className="size-3 shrink-0 animate-spin text-status-running" />;
    case "failed":
      return <XCircle className="size-3 shrink-0 text-status-failed" />;
    case "stopped":
      return <CircleSlash className="size-3 shrink-0" />;
    case "finished":
      return <CheckCircle2 className="size-3 shrink-0 text-status-done" />;
  }
}

/** The agent type as a small pill, when the provider names one. */
export function SubagentTypePill({ type }: { type: string | undefined }) {
  if (!type) return null;
  return (
    <span className="shrink-0 rounded-full bg-muted px-2 py-px font-mono text-3xs text-muted-foreground">
      {type}
    </span>
  );
}
