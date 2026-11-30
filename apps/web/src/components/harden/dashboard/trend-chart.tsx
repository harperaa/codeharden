import { useState } from "react";

/** One measure's daily values, oldest first; null is a day nothing is known about (a gap). */
export interface TrendSeries {
  label: string;
  days: string[];
  values: Array<number | null>;
  /** Per day, who it is made of (for the tooltip when every project is added up). */
  parts?: Array<Array<{ name: string; value: number }>>;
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
const H = 64;
const PAD = 4;

/** A small line chart with its area, one series, a crosshair and a tooltip on hover. */
export function TrendChart({ series }: { series: TrendSeries }) {
  const [hover, setHover] = useState<number | null>(null);
  const known = series.values.filter((v): v is number => v !== null);
  const max = Math.max(1, ...known);
  const n = series.values.length;
  const x = (i: number) => PAD + (n <= 1 ? 0 : (i * (W - 2 * PAD)) / (n - 1));
  const y = (v: number) => H - PAD - (v / max) * (H - 2 * PAD);
  const runs = segments(series.values);
  const last = [...series.values].reverse().find((v) => v !== null) ?? null;
  const at =
    hover === null
      ? null
      : { day: series.days[hover], value: series.values[hover], parts: series.parts?.[hover] };
  const summary = `${series.label}: ${known.length ? `latest ${last}, highest ${max}` : "no data"} over ${n} days`;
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
        className="h-16 w-full overflow-visible text-primary"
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
        {runs.map((run) => {
          const line = run
            .map((p, k) => `${k ? "L" : "M"} ${x(p.i).toFixed(1)} ${y(p.v).toFixed(1)}`)
            .join(" ");
          const first = run[0];
          const end = run[run.length - 1];
          const area =
            first && end
              ? `${line} L ${x(end.i).toFixed(1)} ${H - PAD} L ${x(first.i).toFixed(1)} ${H - PAD} Z`
              : "";
          return (
            <g key={first?.i ?? 0}>
              <path d={area} fill="currentColor" fillOpacity={0.12} />
              <path
                d={line}
                fill="none"
                stroke="currentColor"
                strokeWidth={2}
                vectorEffect="non-scaling-stroke"
                strokeLinejoin="round"
              />
              {run.length === 1 && first && (
                <circle cx={x(first.i)} cy={y(first.v)} r={2.5} fill="currentColor" />
              )}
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
      {at && (
        <div
          className="pointer-events-none absolute top-5 left-1/2 z-20 -translate-x-1/2 rounded-md border border-border bg-popover px-2 py-1 text-xs shadow-md"
          role="status"
        >
          <div className="font-medium">{at.day}</div>
          <div className="tabular-nums">
            {at.value === null || at.value === undefined
              ? "No data"
              : `${series.label}: ${at.value}`}
          </div>
          {at.parts?.slice(0, 5).map((p) => (
            <div key={p.name} className="text-muted-foreground tabular-nums">
              {p.name}: {p.value}
            </div>
          ))}
        </div>
      )}
    </figure>
  );
}
