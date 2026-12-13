import type { Session } from "@codeden/contracts";
import { cn } from "@/lib/utils";
import { chipParts, costTitle, PLACE_ICON } from "./place-text";
import { useMinuteClock, useSessionPlacement } from "./use-placements";

/**
 * The session header's chip for a session in a sandbox (§10.2): its backend, region, the time
 * left in its run when the backend has a cap, and its compute cost, which is not the model's
 * tokens ("Vercel Sandbox · iad1 · ≈ $0.012 compute"), with its size and what the cost is in
 * the tooltip. Nothing for a session on this computer (one line in upstream's
 * `thread-header.tsx`).
 */
export function SandboxChip({ session, className }: { session: Session; className?: string }) {
  const query = useSessionPlacement(session);
  const now = useMinuteClock();
  const place = query.data?.place;
  if (!place || place.where === "this-computer") return null;
  const Icon = PLACE_ICON[place.where];
  const parts = chipParts(place, now);
  const where = [
    `Runs on ${place.label}`,
    place.sandbox,
    place.sizeLabel,
    place.status === "pending" ? "Not started there yet" : null,
    place.status === "gone" ? "Its sandbox was removed" : null,
  ]
    .filter(Boolean)
    .join(" · ");
  const title = place.status === "pending" ? where : `${where}\n${costTitle(place)}`;
  return (
    <span
      title={title}
      className={cn(
        "inline-flex h-6 max-w-96 min-w-0 items-center gap-1.5 rounded-md border border-border/80 px-2 text-2xs text-muted-foreground [&_svg]:size-3",
        place.status !== "placed" && "border-dashed opacity-70",
        className,
      )}
      data-testid="sandbox-chip"
    >
      <Icon />
      <span className="min-w-0 truncate">{parts.where}</span>
      {/* The compute figure is never cut short: the place's words give way first. */}
      {parts.cost && (
        <span className="shrink-0 whitespace-nowrap text-foreground/90" data-testid="sandbox-cost">
          {` · ${parts.cost}`}
        </span>
      )}
    </span>
  );
}
