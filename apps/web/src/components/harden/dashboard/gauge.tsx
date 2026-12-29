import { type DashboardScoreKind, dashboardBand, dashboardBandWord } from "@codeden/contracts";
import { cn } from "@/lib/utils";
import { BAND_CLASS } from "./colors";

const NAMES: Record<DashboardScoreKind, string> = { confidence: "Merge confidence", risk: "Risk" };

/** The arc of a three-quarter ring, from 135° round to 45°, filled to `fraction`. */
function arc(fraction: number, r: number, c: number): string {
  const start = (135 * Math.PI) / 180;
  const sweep = (270 * Math.PI) / 180;
  const end = start + sweep * Math.max(0, Math.min(1, fraction));
  const x0 = c + r * Math.cos(start);
  const y0 = c + r * Math.sin(start);
  const x1 = c + r * Math.cos(end);
  const y1 = c + r * Math.sin(end);
  const large = end - start > Math.PI ? 1 : 0;
  return `M ${x0.toFixed(2)} ${y0.toFixed(2)} A ${r} ${r} 0 ${large} 1 ${x1.toFixed(2)} ${y1.toFixed(2)}`;
}

/**
 * A compact radial gauge: the number inside, a word under it, the arc coloured by how safe the
 * value is. `value` null: the item isn't a merge and has no score.
 */
export function ScoreGauge({
  kind,
  value,
  size = 44,
  showWord = true,
  className,
}: {
  kind: DashboardScoreKind;
  value: number | null;
  size?: number;
  showWord?: boolean;
  className?: string;
}) {
  const c = 22;
  const r = 18;
  const word = value === null ? "Not a merge" : dashboardBandWord(kind, value);
  const band = value === null ? null : dashboardBand(kind, value);
  const label =
    value === null
      ? `${NAMES[kind]}: not scored, not a merge`
      : `${NAMES[kind]} ${value} of 100, ${word.toLowerCase()}`;
  return (
    <div
      className={cn("flex w-[64px] shrink-0 flex-col items-center", className)}
      data-band={band ?? "none"}
    >
      <svg
        role="img"
        aria-label={label}
        viewBox="0 0 44 44"
        width={size}
        height={size}
        className={cn(band ? BAND_CLASS[band] : "text-muted-foreground")}
      >
        <title>{label}</title>
        <path
          d={arc(1, r, c)}
          fill="none"
          stroke="currentColor"
          strokeOpacity={0.15}
          strokeWidth={4}
          strokeLinecap="round"
        />
        {value !== null && value > 0 && (
          <path
            d={arc(value / 100, r, c)}
            fill="none"
            stroke="currentColor"
            strokeWidth={4}
            strokeLinecap="round"
          />
        )}
        <text
          x={c}
          y={c + 4}
          textAnchor="middle"
          className="fill-foreground text-[12px] font-semibold tabular-nums"
        >
          {value === null ? "–" : value}
        </text>
      </svg>
      {showWord && (
        <span className="mt-[-4px] max-w-full truncate text-center text-[10px] leading-tight text-muted-foreground">
          {kind === "confidence" ? "Confidence" : "Risk"}
          <span className="block truncate text-foreground/80">{word}</span>
        </span>
      )}
    </div>
  );
}
