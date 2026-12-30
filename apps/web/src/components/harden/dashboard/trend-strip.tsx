import {
  DASHBOARD_MEASURE_HINTS,
  DASHBOARD_MEASURE_LABELS,
  type DashboardHistory,
  type DashboardHistoryDays,
  type DashboardMeasure,
  type DashboardProjectLine,
} from "@codeden/contracts";
import { ChevronDown, ChevronRight } from "lucide-react";
import { useState } from "react";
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
import { TrendChart, type TrendLine, type TrendSeries } from "./trend-chart";
import { useDashboardHistory } from "./use-dashboard";
import { useView } from "./view-state";

export const TREND_MEASURES: DashboardMeasure[] = [
  "openPrs",
  "issues",
  "blockers",
  "questions",
  "approvals",
];
const RANGES: DashboardHistoryDays[] = [7, 30, 90];

/** The most projects drawn as lines of their own; the rest are added up as "Others". */
export const TREND_LINES_MAX = 5;

/**
 * The project lines' colours. None is one of the gauges' five band colours (blue, green, yellow,
 * orange, red) or near one: every hue is at least 15° from each band's (a test computes it), so a
 * project line never reads as a score; and only one is green-ish (teal), so two lines never both
 * read as green in the light theme.
 */
export const PROJECT_HEX: ReadonlyArray<{ light: string; dark: string }> = [
  { light: "#c026d3", dark: "#e879f9" }, // fuchsia
  { light: "#0f766e", dark: "#2dd4bf" }, // teal
  { light: "#7c3aed", dark: "#a78bfa" }, // violet
  { light: "#4338ca", dark: "#818cf8" }, // indigo
  { light: "#be185d", dark: "#f472b6" }, // pink
  { light: "#0e7490", dark: "#67e8f9" }, // cyan
];
const PROJECT_COLORS = [
  "text-[#c026d3] dark:text-[#e879f9]",
  "text-[#0f766e] dark:text-[#2dd4bf]",
  "text-[#7c3aed] dark:text-[#a78bfa]",
  "text-[#4338ca] dark:text-[#818cf8]",
  "text-[#be185d] dark:text-[#f472b6]",
  "text-[#0e7490] dark:text-[#67e8f9]",
];

/**
 * A project's colour, from its id: the same in every chart and on every visit, and it doesn't
 * change when another project is added. Exported for tests.
 */
export function projectColorIndex(projectId: string): number {
  let h = 0;
  for (const c of projectId) h = (h * 31 + (c.codePointAt(0) ?? 0)) >>> 0;
  return h % PROJECT_COLORS.length;
}

/**
 * The colours of the projects drawn together: each starts at its id's slot and, when an earlier
 * one took that colour, takes the next free one, in the order of the ids sorted. With at most
 * `TREND_LINES_MAX` lines and more colours than that, no two drawn lines share a colour, and the
 * same drawn set always gets the same colours. Exported for tests.
 */
export function projectColorSlots(projectIds: readonly string[]): Map<string, number> {
  const slots = new Map<string, number>();
  const used = new Set<number>();
  for (const id of [...new Set(projectIds)].sort()) {
    let slot = projectColorIndex(id);
    for (let step = 0; step < PROJECT_COLORS.length && used.has(slot); step++) {
      slot = (slot + 1) % PROJECT_COLORS.length;
    }
    used.add(slot);
    slots.set(id, slot);
  }
  return slots;
}
const OTHERS_COLOR = "text-[#6b7280] dark:text-[#9ca3af]";

const add = (a: number | null, b: number | null) => (a === null ? b : b === null ? a : a + b);

/**
 * Which projects get a line of their own: the chosen one, or the busiest (by everything they
 * counted over the range), at most `TREND_LINES_MAX`; the others are added up. Exported for tests.
 */
export function trendProjects(
  history: DashboardHistory,
  projects: readonly { projectId: string; name: string }[],
  scope: string | null,
): { drawn: Array<{ projectId: string; name: string; colorClass: string }>; others: string[] } {
  const colored = (list: readonly { projectId: string; name: string }[]) => {
    const slots = projectColorSlots(list.map((p) => p.projectId));
    return list.map((p) => ({
      projectId: p.projectId,
      name: p.name,
      colorClass: PROJECT_COLORS[slots.get(p.projectId) ?? -1] ?? OTHERS_COLOR,
    }));
  };
  if (scope) {
    const p = projects.find((x) => x.projectId === scope);
    return p ? { drawn: colored([p]), others: [] } : { drawn: [], others: [] };
  }
  const weight = (id: string) => {
    const s = history.series.find((x) => x.projectId === id);
    if (!s) return 0;
    return TREND_MEASURES.reduce(
      (sum, m) => sum + (s.values[m] ?? []).reduce<number>((a, v) => a + (v ?? 0), 0),
      0,
    );
  };
  // Only projects the trend has a series for (the line for work without a project has none).
  const charted = projects.filter((p) => history.series.some((s) => s.projectId === p.projectId));
  const ranked = [...charted].sort(
    (a, b) => weight(b.projectId) - weight(a.projectId) || a.name.localeCompare(b.name),
  );
  const drawn = colored(ranked.slice(0, TREND_LINES_MAX));
  // Keep the list's own order, so a project doesn't change place from chart to chart.
  drawn.sort(
    (a, b) =>
      projects.findIndex((p) => p.projectId === a.projectId) -
      projects.findIndex((p) => p.projectId === b.projectId),
  );
  return { drawn, others: ranked.slice(TREND_LINES_MAX).map((p) => p.projectId) };
}

/** One measure's chart: a line per drawn project, "Others" added up, and the total. Exported for tests. */
export function trendSeries(
  history: DashboardHistory,
  measure: DashboardMeasure,
  picked: ReturnType<typeof trendProjects>,
): TrendSeries {
  const valuesOf = (id: string) =>
    history.series.find((s) => s.projectId === id)?.values[measure] ?? history.days.map(() => null);
  const lines: TrendLine[] = picked.drawn.map((p) => ({
    id: p.projectId,
    name: p.name,
    colorClass: p.colorClass,
    values: valuesOf(p.projectId),
  }));
  if (picked.others.length) {
    lines.push({
      id: "others",
      name: `Others (${picked.others.length})`,
      colorClass: OTHERS_COLOR,
      others: true,
      values: history.days.map((_, d) =>
        picked.others.reduce<number | null>((sum, id) => add(sum, valuesOf(id)[d] ?? null), null),
      ),
    });
  }
  const total = history.days.map((_, d) =>
    lines.reduce<number | null>((sum, l) => add(sum, l.values[d] ?? null), null),
  );
  return {
    label: DASHBOARD_MEASURE_LABELS[measure],
    hint: DASHBOARD_MEASURE_HINTS[measure],
    days: history.days,
    lines,
    total,
  };
}

/** Days with anything known: under two, there is no history to draw yet. */
export function knownDays(history: DashboardHistory): number {
  return history.days.filter((_, d) =>
    history.series.some((s) => TREND_MEASURES.some((m) => (s.values[m]?.[d] ?? null) !== null)),
  ).length;
}

/**
 * The flat strip at the top: open PRs, open issues, blockers, questions and approvals over time,
 * one line per project in each chart with a shared legend; the selector narrows it to one.
 */
export function TrendStrip({ projects }: { projects: DashboardProjectLine[] }) {
  const v = useView();
  const history = useDashboardHistory(v.trendDays, v.trendOpen);
  const names = new Map(projects.map((p) => [p.projectId, p.name]));
  const scope = v.trendProject && names.has(v.trendProject) ? v.trendProject : null;
  const data = history.data;
  const picked = data ? trendProjects(data, projects, scope) : null;
  const series = data && picked ? TREND_MEASURES.map((m) => trendSeries(data, m, picked)) : [];
  const startsToday = data ? knownDays(data) < 2 : false;
  // A project picked out in the legend: hovered or focused for a moment, or tapped to keep it
  // (a phone has no hover).
  const [hovered, setHovered] = useState<string | null>(null);
  const [pinned, setPinned] = useState<string | null>(null);
  const shownHighlight = hovered ?? pinned;
  return (
    <section
      aria-label="Trend"
      className="border-b border-border px-3 py-1.5 sm:px-4"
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
            <fieldset className="m-0 flex min-w-0 flex-wrap rounded-md border border-border p-0 sm:hidden">
              <legend className="sr-only">Measure</legend>
              {TREND_MEASURES.map((m) => (
                <button
                  key={m}
                  type="button"
                  aria-pressed={v.trendMeasure === m}
                  title={DASHBOARD_MEASURE_HINTS[m]}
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
            {data && (
              <span
                className="ml-auto hidden text-2xs text-muted-foreground md:inline"
                data-testid="trend-note"
              >
                {startsToday
                  ? "History starts today: the lines grow from here."
                  : "Gaps are days with no record."}
              </span>
            )}
          </>
        )}
      </div>
      {v.trendOpen && (
        <div className="mt-1.5">
          {history.isError ? (
            <p className="text-xs text-muted-foreground">The trend couldn't be loaded.</p>
          ) : !data || !picked ? (
            <Skeleton className="h-[84px] w-full" />
          ) : (
            <>
              {startsToday && (
                <p className="mb-1 text-2xs text-muted-foreground md:hidden">
                  History starts today: the lines grow from here.
                </p>
              )}
              <div className="grid gap-3 sm:grid-cols-3 lg:grid-cols-5">
                {TREND_MEASURES.map((m, i) => (
                  <div key={m} className={cn(m !== v.trendMeasure && "hidden sm:block")}>
                    {series[i] && <TrendChart series={series[i]} highlight={shownHighlight} />}
                  </div>
                ))}
              </div>
              <div className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-0.5 text-2xs text-muted-foreground">
                {/* Hover, focus or tap a project to pick out its line in every chart. */}
                <ul className="flex flex-wrap gap-x-1" aria-label="Projects in the charts">
                  {(series[0]?.lines ?? []).map((l) => (
                    <li key={l.id}>
                      <button
                        type="button"
                        aria-pressed={pinned === l.id}
                        data-testid="trend-legend-item"
                        onMouseEnter={() => setHovered(l.id)}
                        onMouseLeave={() => setHovered(null)}
                        onFocus={() => setHovered(l.id)}
                        onBlur={() => setHovered(null)}
                        onClick={() => setPinned(pinned === l.id ? null : l.id)}
                        className={cn(
                          "flex items-center gap-1 rounded px-1 py-0.5 hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none",
                          shownHighlight === l.id && "bg-muted font-medium text-foreground",
                        )}
                      >
                        <span
                          className={cn(
                            "inline-block size-2 bg-current",
                            l.others ? "rounded-none" : "rounded-full",
                            l.colorClass,
                          )}
                        />
                        {l.name}
                      </button>
                    </li>
                  ))}
                </ul>
                <details className="ml-auto">
                  <summary className="cursor-pointer">Data table</summary>
                  <div className="max-h-48 overflow-auto">
                    <table className="mt-1 w-full tabular-nums">
                      <thead>
                        <tr>
                          <th className="text-left font-medium">Day</th>
                          {series.map((s) => (
                            <th key={s.label} className="px-1 text-right font-medium">
                              {s.label}
                            </th>
                          ))}
                        </tr>
                      </thead>
                      <tbody>
                        {data.days.map((day, d) => (
                          <tr key={day}>
                            <td>{day}</td>
                            {series.map((s) => (
                              <td key={s.label} className="px-1 text-right">
                                {s.total[d] ?? "–"}
                              </td>
                            ))}
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </details>
              </div>
            </>
          )}
        </div>
      )}
    </section>
  );
}
