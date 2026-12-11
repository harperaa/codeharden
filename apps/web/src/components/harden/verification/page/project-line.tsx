import type { VerificationProjectView } from "@codeden/contracts";
import { ChevronRight } from "lucide-react";
import { cn } from "@/lib/utils";
import { foldSummary } from "./view-state";

/**
 * A project block's line on the Verification page: folds the block open or shut, says whether
 * verification mode is on and the block's few figures that matter most, so a folded block
 * still says where it stands.
 */
export function ProjectLine({
  view,
  name,
  days,
  folded,
  onToggle,
}: {
  view: VerificationProjectView;
  name: string;
  days: number;
  folded: boolean;
  onToggle: () => void;
}) {
  const figures = foldSummary(view);
  return (
    <button
      type="button"
      className="flex w-full flex-wrap items-center gap-x-2 gap-y-0.5 px-3 py-2 text-left text-sm hover:bg-muted/40 focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
      onClick={onToggle}
      aria-expanded={!folded}
      data-testid="verification-project-line"
    >
      <ChevronRight
        className={cn("size-4 text-muted-foreground transition-transform", !folded && "rotate-90")}
      />
      <span className="font-semibold">{name}</span>
      <span className="text-xs text-muted-foreground">
        Mode: {view.active ? "on" : view.mode ? "on (not in effect)" : "off"}
      </span>
      {/* Kept when open too, like the Dashboard's line: the block's own rows give the detail. */}
      <span
        className="text-xs text-muted-foreground tabular-nums"
        data-testid="verification-fold-summary"
        title={`In verification: now; the rest over the last ${days} days${folded ? "; open the project for more" : ""}`}
      >
        {figures.map((f, i) => (
          <span key={f.key}>
            {i > 0 && " · "}
            <span className={cn(f.bad && "text-status-failed")} title={f.hint}>
              {f.text}
            </span>
          </span>
        ))}
      </span>
    </button>
  );
}
