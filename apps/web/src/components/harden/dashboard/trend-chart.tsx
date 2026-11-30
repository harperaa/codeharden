import { useState } from "react";

/** One line of a chart: a project (or "Others"), its colour class and its daily values. */
export interface TrendLine {
  id: string;
  name: string;
  /** Tailwind classes that set `currentColor` in both themes. */
  colorClass: string;
  values: Array<number | null>;
}

/** One measure's lines, oldest day first; null is a day nothing is known about (a gap). */
export interface TrendSeries {
  label: string;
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

/** A small chart, one line per project, a crosshair and a tooltip with each project's value. */
export function TrendChart({ series }: { series: TrendSeries }) {
  const [hover, setHover] = useState<number | null>(null);
  const known = series.lines.flatMap((l) => l.values.filter((v): v is number => v !== null));
  const max = Math.max(1, ...known);
  const n = series.days.length;
  const x = (i: number) => PAD + (n <= 1 ? 0 : (i * (W - 2 * PAD)) / (n - 1));
  const y = (v: number) => H - PAD - (v / max) * (H - 2 * PAD);
  const last = [...series.total].reverse().find((v) => v !== null) ?? null;
  const summary = `${series.label}: ${known.length ? `latest ${last} in all, highest one project ${max}` : "no data"} over ${n} days, ${series.lines.length} line${series.lines.length === 1 ? "" : "s"}`;
  return (
    <figure className="relative min-w-0" data-testid="trend-chart">
      <figcaption className="mb-0.5 flex items-baseline justify-between text-xs">
        <span className="font-medium">{series.label}</span>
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
        {series.lines.map((line) => (
          <g key={line.id} className={line.colorClass} data-line={line.id}>
            {segments(line.values).map((run) => {
              const first = run[0];
              const d = run
                .map((p, k) => `${k ? "L" : "M"} ${x(p.i).toFixed(1)} ${y(p.v).toFixed(1)}`)
                .join(" ");
              return run.length === 1 && first ? (
                <circle key={first.i} cx={x(first.i)} cy={y(first.v)} r={2} fill="currentColor" />
              ) : (
                <path
                  key={first?.i ?? 0}
                  d={d}
                  fill="none"
                  stroke="currentColor"
                  strokeWidth={1.75}
                  vectorEffect="non-scaling-stroke"
                  strokeLinejoin="round"
                />
              );
            })}
          </g>
        ))}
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
          className="pointer-events-none absolute top-5 left-1/2 z-20 -translate-x-1/2 rounded-md border border-border bg-popover px-2 py-1 text-xs whitespace-nowrap shadow-md"
          role="status"
        >
          <div className="font-medium">{series.days[hover]}</div>
          {series.lines.map((l) => (
            <div key={l.id} className="flex items-center gap-1.5 tabular-nums">
              <span className={`inline-block size-2 rounded-full bg-current ${l.colorClass}`} />
              <span className="text-muted-foreground">{l.name}:</span>{" "}
              {l.values[hover] ?? "no data"}
            </div>
          ))}
        </div>
      )}
    </figure>
  );
}
