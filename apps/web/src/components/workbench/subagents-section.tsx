import { useQueryClient } from "@tanstack/react-query";
import { useEffect, useMemo, useRef } from "react";
import { useShallow } from "zustand/react/shallow";
import {
  SubagentStateIcon,
  SubagentTypePill,
  subagentStateLabel,
  useChildActivity,
  useSubagentFigures,
} from "@/components/thread/cards/subagent-run";
import { usageKeys, useSessionSubagents, useSessionUsage } from "@/components/usage/api";
import {
  mergeSubagents,
  type SubagentRun,
  subagentEntries,
  threadInterrupted,
} from "@/lib/transcript/subagents";
import { useLayoutStore } from "@/stores/layout";
import { useTranscriptsStore } from "@/stores/transcripts";
import { subagentsSummary } from "./subagents-summary";

/**
 * All of the session's subagent runs: the server's list, which has the ones in turns that aren't
 * loaded, with the transcript's live items over it.
 */
function useSubagentRuns(sessionId: string): { runs: SubagentRun[]; error: Error | null } {
  const queryClient = useQueryClient();
  const live = useTranscriptsStore(useShallow((s) => subagentEntries(s.byId[sessionId])));
  // The child threads that were cut off, by id, so the list changes only when one is.
  const cutOff = useTranscriptsStore(
    useShallow((s) => {
      const t = s.byId[sessionId];
      return Object.keys(t?.threads ?? {}).filter((id) => threadInterrupted(t, id));
    }),
  );
  // A run in a turn that isn't loaded gets no live updates of its own: ask again while one runs.
  const { data, error } = useSessionSubagents(sessionId, (list) =>
    mergeSubagents(list, live, new Set(cutOff)).some((r) => r.state === "running" && !r.live),
  );
  // Caught up after the connection came back: the list may have missed what happened meanwhile.
  const current = useTranscriptsStore((s) => Boolean(s.current[sessionId]));
  const was = useRef(current);
  useEffect(() => {
    if (current && !was.current)
      void queryClient.invalidateQueries({ queryKey: usageKeys.subagents(sessionId) });
    was.current = current;
  }, [current, queryClient, sessionId]);

  const listed = data?.subagents;
  const runs = useMemo(
    () => mergeSubagents(listed ?? [], live, new Set(cutOff)),
    [listed, live, cutOff],
  );
  return { runs, error };
}

/**
 * Session details' Subagents section (§7.3, §13): every subagent the session ran, whichever turn
 * started it, with what each is doing or what it took. Not shown for a session without any.
 */
export function SubagentsSection({ sessionId }: { sessionId: string }) {
  const { runs, error } = useSubagentRuns(sessionId);
  const { data: usage } = useSessionUsage(runs.length > 0 ? sessionId : undefined);
  if (runs.length === 0 && !error) return null;
  const { text, note } = subagentsSummary(runs, usage?.subagents, usage?.billing ?? "unknown");
  return (
    <section className="space-y-2" data-testid="session-subagents">
      <div className="flex flex-wrap items-baseline justify-between gap-x-3">
        <h3 className="text-2xs font-medium text-muted-foreground">Subagents</h3>
        <span
          className="text-2xs text-muted-foreground tabular-nums"
          data-testid="subagents-summary"
        >
          {text}
        </span>
      </div>
      {error && (
        <p className="text-2xs text-status-failed">
          Couldn't load the full list, so older subagents may be missing: {error.message}
        </p>
      )}
      {runs.length > 0 && (
        <ul className="max-h-96 divide-y divide-border/60 overflow-y-auto rounded-lg border border-border scroll-thin">
          {runs.map((run) => (
            <li key={run.item.id}>
              <SubagentRow run={run} sessionId={sessionId} />
            </li>
          ))}
        </ul>
      )}
      {note && <p className="text-3xs text-muted-foreground">{note}</p>}
    </section>
  );
}

function SubagentRow({ run, sessionId }: { run: SubagentRun; sessionId: string }) {
  const { item, state } = run;
  const openChild = useLayoutStore((s) => s.openChildThread);
  const { line } = useChildActivity(sessionId, item.childThreadId);
  const { figures, title } = useSubagentFigures(sessionId, item, state);
  const running = state === "running";
  return (
    <button
      type="button"
      // The item lets the panel load the thread when its turn isn't loaded yet.
      onClick={() => openChild(sessionId, item.childThreadId, undefined, item.id)}
      className="block w-full px-3 py-2 text-left transition-colors outline-none hover:bg-accent/60 focus-visible:bg-accent/60"
      data-testid="subagent-row"
      data-state={state}
    >
      <span className="flex items-center gap-2">
        <span className="min-w-0 flex-1 truncate text-[12.5px]">
          {item.description ?? "Subagent"}
        </span>
        <SubagentTypePill type={item.agentType} />
      </span>
      <span className="mt-0.5 flex items-center gap-1.5 text-2xs text-muted-foreground">
        <SubagentStateIcon state={state} />
        <span className="shrink-0">{subagentStateLabel[state]}</span>
        {running && line && <span className="min-w-0 truncate text-shine">· {line}</span>}
        {figures.length > 0 && (
          <span className="min-w-0 truncate tabular-nums" title={title}>
            · {figures.join(" · ")}
          </span>
        )}
      </span>
    </button>
  );
}
