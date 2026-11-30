import { BAND_CLASS, BAND_LEGEND } from "./colors";

/**
 * The gauges' colour scale, compact, beside the view controls: one scale for both scores, from
 * safe (blue) to unsafe (red). Hover or focus it for each step's range; the number and word under
 * every gauge carry the same meaning, so colour is never the only signal.
 */
export function ScaleLegend() {
  const ranges = BAND_LEGEND.map(
    (s) => `${s.band}: confidence ${s.confidence}, risk ${s.risk}`,
  ).join("; ");
  return (
    <span
      className="inline-flex h-8 items-center gap-1 px-1 text-2xs text-muted-foreground"
      title={`The gauges' colours, safest first. ${ranges}.`}
      data-testid="scale-legend"
    >
      <span>Safe</span>
      {BAND_LEGEND.map((s) => (
        <svg
          key={s.band}
          viewBox="0 0 10 10"
          width={10}
          height={10}
          className={BAND_CLASS[s.band]}
          aria-hidden
        >
          <circle cx={5} cy={5} r={4.5} fill="currentColor" />
        </svg>
      ))}
      <span>Unsafe</span>
      <span className="sr-only">
        The gauges' colours, safest first: blue, green, yellow, orange, red. {ranges}.
      </span>
    </span>
  );
}
