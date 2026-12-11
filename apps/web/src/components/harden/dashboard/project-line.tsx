import { DASHBOARD_NO_PROJECT, type DashboardProjectLine } from "@codeden/contracts";
import { useNavigate } from "@tanstack/react-router";
import { ChevronRight, LoaderCircle } from "lucide-react";
import { cn } from "@/lib/utils";
import { LINE_STATS, STAT_HINTS, STAT_LABELS, STAT_ONE } from "./logic";
import type { DashboardStatFilter } from "./view-state";

const BAD: ReadonlySet<DashboardStatFilter> = new Set(["failing", "failures", "blockers"]);

/**
 * A project's line: fold it open or shut, see its figures, click one to show only those items
 * (again to clear). "Running" opens the project: sessions aren't items.
 */
export function ProjectLine({
  line,
  folded,
  stat,
  shown,
  total,
  onToggle,
  onStat,
}: {
  line: DashboardProjectLine;
  folded: boolean;
  stat: DashboardStatFilter | null;
  /** How many of its items the filters leave. */
  shown: number;
  /** How many items it has without filters. */
  total: number;
  onToggle: () => void;
  onStat: (stat: DashboardStatFilter) => void;
}) {
  const navigate = useNavigate();
  const s = line.stats;
  return (
    <div
      className="sticky top-0 z-10 flex flex-wrap items-center gap-x-3 gap-y-1.5 border-b border-border bg-card/95 px-3 py-2 backdrop-blur"
      data-testid="project-line"
      data-project={line.projectId}
    >
      <button
        type="button"
        onClick={onToggle}
        aria-expanded={!folded}
        className="flex min-w-0 items-center gap-1.5 rounded-md text-left focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
      >
        <ChevronRight
          className={cn(
            "size-4 text-muted-foreground transition-transform",
            !folded && "rotate-90",
          )}
        />
        <span className="truncate text-sm font-semibold">{line.name}</span>
        <span className="text-xs text-muted-foreground tabular-nums" data-testid="line-count">
          {stat === "issues" ? (
            // The figure lists issues, not items: count what is shown.
            `${s.issues} open issue${s.issues === 1 ? "" : "s"}`
          ) : (
            <>
              {shown === total ? "" : `${shown} of `}
              {total} item{total === 1 ? "" : "s"}
              {s.needsYou > 0 ? `, ${s.needsYou} need${s.needsYou === 1 ? "s" : ""} you` : ""}
            </>
          )}
        </span>
      </button>
      <fieldset className="m-0 flex min-w-0 flex-wrap items-center gap-1 border-0 p-0">
        <legend className="sr-only">{line.name} figures</legend>
        <button
          type="button"
          onClick={() =>
            line.projectId === DASHBOARD_NO_PROJECT
              ? void navigate({ to: "/" })
              : void navigate({ to: "/projects/$projectId", params: { projectId: line.projectId } })
          }
          className="inline-flex h-6 items-center gap-1 rounded-md px-1.5 text-xs text-muted-foreground hover:bg-muted"
          title="Sessions working now; opens the project"
        >
          <LoaderCircle
            className={cn("size-3", s.running > 0 && "animate-spin text-status-running")}
          />
          <span className="tabular-nums">{s.running}</span> {STAT_LABELS.running}
        </button>
        {LINE_STATS.map((key) => {
          const value = s[key];
          const on = stat === key;
          return (
            <button
              key={key}
              type="button"
              aria-pressed={on}
              onClick={() => onStat(key)}
              disabled={value === 0 && !on}
              title={`${STAT_HINTS[key] ? `${STAT_HINTS[key]} ` : ""}${
                on
                  ? "Click to show all of this project's items."
                  : `Click to show only ${STAT_LABELS[key].toLowerCase()}.`
              }`}
              className={cn(
                "inline-flex h-6 items-center gap-1 rounded-md border px-1.5 text-xs tabular-nums transition-colors",
                on
                  ? "border-primary bg-primary/25 text-foreground ring-1 ring-primary"
                  : "border-transparent hover:bg-muted",
                value === 0 && !on && "opacity-45",
                value > 0 && BAD.has(key) && !on && "text-status-failed",
              )}
            >
              <span className="font-semibold">{value}</span>
              <span className={cn(!on && !BAD.has(key) && "text-muted-foreground")}>
                {value === 1 ? STAT_ONE[key] : STAT_LABELS[key]}
              </span>
            </button>
          );
        })}
      </fieldset>
    </div>
  );
}
