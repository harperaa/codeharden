import { useLayoutEffect, useRef, useState } from "react";

/** One line of a chart: a project (or "Others"), its colour class and its daily values. */
export interface TrendLine {
  id: string;
  name: string;
  /** Tailwind classes that set `currentColor` in both themes. */
  colorClass: string;
  values: Array<number | null>;
  /**
   * "Others", added up: drawn dashed and muted, and off the scale, so a sum of many projects
   * never flattens the named ones (a value above their highest is drawn at the top).
   */
  others?: boolean;
}

/** One measure's lines, oldest day first; null is a day nothing is known about (a gap). */
export interface TrendSeries {
  label: string;
  /** What the measure counts (its tooltip). */
  hint?: string;
  days: string[];
  lines: TrendLine[];
  /** Every line added up per day (a day nobody knows anything about stays a gap). */
  total: Array<number | null>;
}

/**
 * Runs of known values, so a gap breaks the line instead of being drawn through.
 * Exported for tests.
 */
export function segments(
  values: ReadonlyArray<number | null>,
): Array<Array<{ i: number; v: number }>> {
  const out: Array<Array<{ i: number; v: number }>> = [];
  let run: Array<{ i: number; v: number }> = [];
  values.forEach((v, i) => {
    if (v === null) {
      if (run.length) out.push(run);
      run = [];
    } else run.push({ i, v });
  });
  if (run.length) out.push(run);
  return out;
}

const W = 240;
const H = 48;
const PAD = 3;

/**
 * Where a tooltip `width` wide starts (viewport x): centred on `at`, kept 4 px inside the panel
 * from `panelLeft` to `panelRight`. Exported for tests.
 */
export function tooltipLeft(
  at: number,
  width: number,
  panelLeft: number,
  panelRight: number,
): number {
  return Math.max(panelLeft + 4, Math.min(at - width / 2, panelRight - width - 4));
}

/** The scale's top: the named projects' highest value (Others only when nothing else is known). */
export function chartMax(lines: readonly TrendLine[]): number {
  const valuesOf = (ls: readonly TrendLine[]) =>
    ls.flatMap((l) => l.values.filter((v): v is number => v !== null));
  const named = valuesOf(lines.filter((l) => !l.others));
  return Math.max(1, ...(named.length ? named : valuesOf(lines)));
}

/**
 * A small chart, one line per project, a crosshair and a tooltip with each project's value.
 * `highlight` (a project picked in the legend) is drawn bold and the rest dimmed.
 */
export function TrendChart({
  series,
  highlight = null,
}: {
  series: TrendSeries;
  highlight?: string | null;
}) {
  const [hover, setHover] = useState<number | null>(null);
  const figRef = useRef<HTMLElement>(null);
  const tipRef = useRef<HTMLDivElement>(null);
  const [tipLeft, setTipLeft] = useState(0);
  useLayoutEffect(() => {
    const fig = figRef.current;
    const tip = tipRef.current;
    if (hover === null || !fig || !tip) return;
    const box = fig.getBoundingClientRect();
    const panel = (
      fig.closest('[data-testid="dashboard-page"]') ?? document.documentElement
    ).getBoundingClientRect();
    const n = series.days.length;
    const at = box.left + (n <= 1 ? 0 : (hover / (n - 1)) * box.width);
    const left = tooltipLeft(at, tip.offsetWidth, panel.left, panel.right);
    const next = Math.round(left - box.left);
    setTipLeft((current) => (current === next ? current : next));
  }, [hover, series.days.length]);
  const known = series.lines.flatMap((l) => l.values.filter((v): v is number => v !== null));
  const max = chartMax(series.lines);
  const n = series.days.length;
  const x = (i: number) => PAD + (n <= 1 ? 0 : (i * (W - 2 * PAD)) / (n - 1));
  const y = (v: number) => H - PAD - (Math.min(v, max) / max) * (H - 2 * PAD);
  const last = [...series.total].reverse().find((v) => v !== null) ?? null;
  const summary = `${series.label}: ${known.length ? `latest ${last} in all, highest named project ${max}` : "no data"} over ${n} days, ${series.lines.length} line${series.lines.length === 1 ? "" : "s"}`;
  return (
    <figure ref={figRef} className="relative min-w-0" data-testid="trend-chart">
      <figcaption className="mb-0.5 flex items-baseline justify-between text-xs">
        <span className="font-medium" title={series.hint}>
          {series.label}
        </span>
        <span className="tabular-nums text-muted-foreground">{last ?? "–"}</span>
      </figcaption>
      <svg
        role="img"
        aria-label={summary}
        viewBox={`0 0 ${W} ${H}`}
        preserveAspectRatio="none"
        className="h-12 w-full overflow-visible"
        onMouseLeave={() => setHover(null)}
        onMouseMove={(e) => {
          const box = e.currentTarget.getBoundingClientRect();
          const i = Math.round(((e.clientX - box.left) / box.width) * (n - 1));
          setHover(Math.max(0, Math.min(n - 1, i)));
        }}
      >
        <title>{summary}</title>
        <line
          x1={0}
          x2={W}
          y1={H - PAD}
          y2={H - PAD}
          className="stroke-border"
          strokeWidth={1}
          vectorEffect="non-scaling-stroke"
        />
        {/* Others first, so the named projects draw over it; the highlighted one last. */}
        {[...series.lines]
          .sort(
            (a, b) =>
              Number(!a.others) - Number(!b.others) ||
              Number(a.id === highlight) - Number(b.id === highlight),
          )
          .map((line) => {
            const dim = highlight !== null && line.id !== highlight;
            const bold = highlight !== null && line.id === highlight;
            return (
              <g
                key={line.id}
                className={line.colorClass}
                data-line={line.id}
                data-highlighted={bold || undefined}
                opacity={dim ? 0.2 : line.others ? 0.7 : 1}
              >
                {segments(line.values).map((run) => {
                  const first = run[0];
                  const d = run
                    .map((p, k) => `${k ? "L" : "M"} ${x(p.i).toFixed(1)} ${y(p.v).toFixed(1)}`)
                    .join(" ");
                  return run.length === 1 && first ? (
                    <circle
                      key={first.i}
                      cx={x(first.i)}
                      cy={y(first.v)}
                      r={2}
                      fill="currentColor"
                    />
                  ) : (
                    <path
                      key={first?.i ?? 0}
                      d={d}
                      fill="none"
                      stroke="currentColor"
                      strokeWidth={bold ? 2.75 : line.others ? 1.25 : 1.75}
                      strokeDasharray={line.others ? "4 3" : undefined}
                      vectorEffect="non-scaling-stroke"
                      strokeLinejoin="round"
                    />
                  );
                })}
              </g>
            );
          })}
        {hover !== null && (
          <line
            x1={x(hover)}
            x2={x(hover)}
            y1={0}
            y2={H}
            className="stroke-foreground/40"
            strokeWidth={1}
            vectorEffect="non-scaling-stroke"
          />
        )}
      </svg>
      <div className="flex justify-between text-[10px] text-muted-foreground">
        <span>{series.days[0]?.slice(5)}</span>
        <span>max {max}</span>
        <span>{series.days[n - 1]?.slice(5)}</span>
      </div>
      {hover !== null && (
        <div
          ref={tipRef}
          // Centred on the crosshair, then kept inside the Dashboard's own panel (never under the
          // sidebar or past the edge), whatever chart it belongs to and however wide it is.
          className="pointer-events-none absolute top-5 z-20 rounded-md border border-border bg-popover px-2 py-1 text-xs whitespace-nowrap shadow-md"
          style={{ left: tipLeft }}
          role="status"
        >
          <div className="font-medium">{series.days[hover]}</div>
          {series.lines.map((l) => (
            <div key={l.id} className="flex items-center gap-1.5 tabular-nums">
              <span className={`inline-block size-2 rounded-full bg-current ${l.colorClass}`} />
              <span className="text-muted-foreground">
                {l.name}
                {l.others ? ", added up" : ""}:
              </span>{" "}
              {l.values[hover] ?? "no data"}
              {l.others && (l.values[hover] ?? 0) > max ? " (above the scale)" : ""}
            </div>
          ))}
          <div className="mt-0.5 border-t border-border pt-0.5 tabular-nums">
            <span className="text-muted-foreground">In all:</span>{" "}
            {series.total[hover] ?? "no data"}
          </div>
        </div>
      )}
    </figure>
  );
}
