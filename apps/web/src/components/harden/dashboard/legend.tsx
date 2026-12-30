import { useState } from "react";
import { BAND_CLASS, BAND_LEGEND } from "./colors";

/**
 * The gauges' colour scale, compact, beside the view controls: one scale for both scores, from
 * safe (blue) to unsafe (red). Each step's range shows as text on hover, on focus and on a tap
 * (a phone has no hover); the number and word under every gauge carry the same meaning, so
 * colour is never the only signal.
 */
export function ScaleLegend() {
  const [hovered, setHovered] = useState(false);
  const [open, setOpen] = useState(false);
  const shown = open || hovered;
  return (
    <span className="relative inline-flex" data-testid="scale-legend">
      <button
        type="button"
        aria-expanded={shown}
        aria-controls="dashboard-scale-ranges"
        onClick={() => setOpen(!open)}
        onMouseEnter={() => setHovered(true)}
        onMouseLeave={() => setHovered(false)}
        onFocus={() => setHovered(true)}
        onBlur={() => {
          setHovered(false);
          setOpen(false);
        }}
        className="inline-flex h-8 items-center gap-1 rounded-md px-1 text-2xs text-muted-foreground hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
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
        <span className="sr-only">: the gauges' colours, show the ranges</span>
      </button>
      {shown && (
        <div
          id="dashboard-scale-ranges"
          role="note"
          className="absolute top-full right-0 z-30 mt-1 w-60 rounded-md border border-border bg-popover p-2 text-xs shadow-md"
          data-testid="scale-ranges"
        >
          <p className="mb-1 text-muted-foreground">One scale for both gauges, safest first:</p>
          <table className="w-full tabular-nums">
            <thead>
              <tr className="text-muted-foreground">
                <th className="text-left font-medium" />
                <th className="text-left font-medium">Confidence</th>
                <th className="text-left font-medium">Risk</th>
              </tr>
            </thead>
            <tbody>
              {BAND_LEGEND.map((s) => (
                <tr key={s.band}>
                  <td className="flex items-center gap-1 capitalize">
                    <svg
                      viewBox="0 0 10 10"
                      width={10}
                      height={10}
                      className={BAND_CLASS[s.band]}
                      aria-hidden
                    >
                      <circle cx={5} cy={5} r={4.5} fill="currentColor" />
                    </svg>
                    {s.band}
                  </td>
                  <td>{s.confidence}</td>
                  <td>{s.risk}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </span>
  );
}
