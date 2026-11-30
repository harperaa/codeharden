import {
  DASHBOARD_MEASURE_LABELS,
  type DashboardHistory,
  type DashboardHistoryDays,
  type DashboardMeasure,
  type DashboardProjectLine,
} from "@codeden/contracts";
import { ChevronDown, ChevronRight } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Skeleton } from "@/components/ui/skeleton";
import { cn } from "@/lib/utils";
import { TrendChart, type TrendSeries } from "./trend-chart";
import { useDashboardHistory } from "./use-dashboard";
import { useDashboardView } from "./view-state";

const MEASURES: DashboardMeasure[] = ["openPrs", "blockers", "questions", "approvals"];
const RANGES: DashboardHistoryDays[] = [7, 30, 90];

/**
 * One measure for the chosen scope: one project's values, or every project's added up (a day
 * nobody knows anything about stays a gap). Exported for tests.
 */
export function trendSeries(
  history: DashboardHistory,
  measure: DashboardMeasure,
  projectId: string | null,
  names: ReadonlyMap<string, string>,
): TrendSeries {
  const label = DASHBOARD_MEASURE_LABELS[measure];
  if (projectId) {
    const s = history.series.find((x) => x.projectId === projectId);
    return {
      label,
      days: history.days,
      values: s?.values[measure] ?? history.days.map(() => null),
    };
  }
  const values = history.days.map((_, d) => {
    const known = history.series
      .map((s) => s.values[measure][d])
      .filter((v): v is number => v !== null && v !== undefined);
    return known.length ? known.reduce((a, b) => a + b, 0) : null;
  });
  const parts = history.days.map((_, d) =>
    history.series
      .map((s) => ({
        name: names.get(s.projectId) ?? s.projectId,
        value: s.values[measure][d] ?? 0,
      }))
      .filter((p) => p.value > 0)
      .sort((a, b) => b.value - a.value),
  );
  return { label, days: history.days, values, parts };
}

/** The flat strip at the top: open PRs, blockers, questions and approvals over time. */
export function TrendStrip({ projects }: { projects: DashboardProjectLine[] }) {
  const v = useDashboardView();
  const history = useDashboardHistory(v.trendDays, v.trendOpen);
  const names = new Map(projects.map((p) => [p.projectId, p.name]));
  const scope = v.trendProject && names.has(v.trendProject) ? v.trendProject : null;
  const data = history.data;
  const series = data ? MEASURES.map((m) => trendSeries(data, m, scope, names)) : [];
  return (
    <section
      aria-label="Trend"
      className="border-b border-border px-3 py-2 sm:px-4"
      data-testid="trend-strip"
    >
      <div className="flex flex-wrap items-center gap-1.5">
        <button
          type="button"
          onClick={() => v.setTrendOpen(!v.trendOpen)}
          aria-expanded={v.trendOpen}
          className="flex items-center gap-1 rounded-md text-sm font-semibold focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
        >
          {v.trendOpen ? <ChevronDown className="size-4" /> : <ChevronRight className="size-4" />}
          Trend
        </button>
        {v.trendOpen && (
          <>
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <Button size="xs" variant="outline">
                  {scope ? names.get(scope) : "All projects"} <ChevronDown />
                </Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="start">
                <DropdownMenuRadioGroup
                  value={scope ?? ""}
                  onValueChange={(id) => v.setTrendProject(id || null)}
                >
                  <DropdownMenuRadioItem value="">All projects</DropdownMenuRadioItem>
                  {projects.map((p) => (
                    <DropdownMenuRadioItem key={p.projectId} value={p.projectId}>
                      {p.name}
                    </DropdownMenuRadioItem>
                  ))}
                </DropdownMenuRadioGroup>
              </DropdownMenuContent>
            </DropdownMenu>
            <fieldset className="m-0 flex min-w-0 rounded-md border border-border p-0">
              <legend className="sr-only">Range</legend>
              {RANGES.map((d) => (
                <button
                  key={d}
                  type="button"
                  aria-pressed={v.trendDays === d}
                  onClick={() => v.setTrendDays(d)}
                  className={cn(
                    "h-6 px-2 text-xs",
                    v.trendDays === d ? "bg-muted font-semibold" : "text-muted-foreground",
                  )}
                >
                  {d}d
                </button>
              ))}
            </fieldset>
            <fieldset className="m-0 flex min-w-0 rounded-md border border-border p-0 sm:hidden">
              <legend className="sr-only">Measure</legend>
              {MEASURES.map((m) => (
                <button
                  key={m}
                  type="button"
                  aria-pressed={v.trendMeasure === m}
                  onClick={() => v.setTrendMeasure(m)}
                  className={cn(
                    "h-6 px-1.5 text-[11px]",
                    v.trendMeasure === m ? "bg-muted font-semibold" : "text-muted-foreground",
                  )}
                >
                  {DASHBOARD_MEASURE_LABELS[m]}
                </button>
              ))}
            </fieldset>
            {history.data?.firstSnapshotDay && (
              <span className="ml-auto hidden text-2xs text-muted-foreground md:inline">
                Gaps are days with no record. Factory stops and held issues count from{" "}
                {history.data.firstSnapshotDay}.
              </span>
            )}
          </>
        )}
      </div>
      {v.trendOpen && (
        <div className="mt-2">
          {history.isError ? (
            <p className="text-xs text-muted-foreground">The trend couldn't be loaded.</p>
          ) : !data ? (
            <Skeleton className="h-[92px] w-full" />
          ) : (
            <>
              <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
                {MEASURES.map((m, i) => (
                  <div key={m} className={cn(m !== v.trendMeasure && "hidden sm:block")}>
                    {series[i] && <TrendChart series={series[i]} />}
                  </div>
                ))}
              </div>
              <details className="mt-1 text-xs text-muted-foreground">
                <summary className="cursor-pointer">Data table</summary>
                <div className="max-h-48 overflow-auto">
                  <table className="mt-1 w-full tabular-nums">
                    <thead>
                      <tr>
                        <th className="text-left font-medium">Day</th>
                        {MEASURES.map((m) => (
                          <th key={m} className="text-right font-medium">
                            {DASHBOARD_MEASURE_LABELS[m]}
                          </th>
                        ))}
                      </tr>
                    </thead>
                    <tbody>
                      {data.days.map((day, d) => (
                        <tr key={day}>
                          <td>{day}</td>
                          {series.map((s) => (
                            <td key={s.label} className="text-right">
                              {s.values[d] ?? "–"}
                            </td>
                          ))}
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </details>
            </>
          )}
        </div>
      )}
    </section>
  );
}
