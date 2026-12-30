import type { ScheduledRun } from "@codeden/contracts";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { SkipForward } from "lucide-react";
import { toast } from "sonner";
import { useClient } from "@/lib/api";
import { automationKeys, useUpcomingRuns } from "@/lib/automations";
import { formatAt } from "@/lib/cron";
import { until } from "@/lib/format";
import { cn } from "@/lib/utils";

function NextRow({ run }: { run: ScheduledRun }) {
  const client = useClient();
  const queryClient = useQueryClient();
  const skip = useMutation({
    mutationFn: () => client.automations.skipNext(run.automationId, run.projectId ?? ""),
    onSuccess: (skipped) => {
      toast.success(skipped ? `Skipped the ${formatAt(run.at)} run` : "Nothing left to skip");
      void queryClient.invalidateQueries({ queryKey: automationKeys.all });
    },
    onError: (e) => toast.error("Couldn't skip the run", { description: e.message }),
  });
  return (
    <div
      className={cn(
        "group relative flex min-h-9 items-center gap-2 rounded-md px-2 text-[13px] hover:bg-accent/50",
        run.skipped && "text-muted-foreground",
      )}
      data-testid="next-run"
      data-skipped={run.skipped || undefined}
      title={`${run.workKey} · ${formatAt(run.at)}`}
    >
      {run.projectId ? (
        <Link
          to="/projects/$projectId/automations/$automationId"
          params={{ projectId: run.projectId, automationId: run.automationId }}
          className={cn("truncate hover:underline", run.skipped && "line-through")}
        >
          {run.name}
        </Link>
      ) : (
        <span className={cn("truncate", run.skipped && "line-through")}>{run.name}</span>
      )}
      <span
        className={cn(
          "ml-auto shrink-0 text-xs text-muted-foreground tabular-nums",
          !run.skipped &&
            "group-focus-within:invisible group-hover:invisible touch:visible! touch:group-hover:visible",
        )}
      >
        {until(run.at)}
      </span>
      {run.skipped ? (
        <span className="shrink-0 text-xs text-muted-foreground">Skipped</span>
      ) : (
        <button
          type="button"
          onClick={() => skip.mutate()}
          disabled={skip.isPending || !run.projectId}
          aria-label={`Skip the next ${run.name} run`}
          className="absolute right-1 flex h-7 shrink-0 items-center gap-1 rounded-md px-1.5 text-xs text-muted-foreground opacity-0 outline-none group-hover:opacity-100 hover:bg-accent hover:text-foreground focus-visible:opacity-100 focus-visible:ring-2 focus-visible:ring-ring touch:static touch:min-h-10 touch:opacity-100"
        >
          <SkipForward className="size-3" /> Skip
        </button>
      )}
    </div>
  );
}

/** Upcoming scheduled runs of a project, live from the scheduler, with skip-next inline. */
export function NextRuns({ projectId, limit = 6 }: { projectId: string; limit?: number }) {
  const { data, isLoading } = useUpcomingRuns(projectId);
  const runs = data ?? [];
  return (
    <div className="-mx-2" data-testid="next-runs">
      {runs.length === 0 ? (
        <p className="px-2 text-[13px] leading-relaxed text-muted-foreground">
          {isLoading
            ? "Loading the schedule…"
            : "Nothing scheduled. Turn on a scheduled automation and its next run shows here."}
        </p>
      ) : (
        runs.slice(0, limit).map((r) => <NextRow key={`${r.automationId}-${r.at}`} run={r} />)
      )}
    </div>
  );
}
