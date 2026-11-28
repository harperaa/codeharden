import type { Session } from "@codeden/contracts";
import { cn } from "@/lib/utils";
import { chipText, costText, PLACE_ICON } from "./place-text";
import { useMinuteClock, useSessionPlacement } from "./use-placements";

/**
 * The session header's chip for a session in a sandbox (§10.2): its backend, region and the time
 * left in its run when the backend has a cap ("Scripted sandboxes · iad1 · 21 h left"), with its
 * size and cost so far in the tooltip. Nothing for a session on this computer (one line in
 * upstream's `thread-header.tsx`).
 */
export function SandboxChip({ session, className }: { session: Session; className?: string }) {
  const query = useSessionPlacement(session);
  const now = useMinuteClock();
  const place = query.data?.place;
  if (!place || place.where === "this-computer") return null;
  const Icon = PLACE_ICON[place.where];
  const text = chipText(place, now);
  const title = [
    `Runs on ${place.label}`,
    place.sandbox,
    place.sizeLabel,
    place.status === "pending" ? "Not started there yet" : null,
    place.status === "gone" ? "Its sandbox was removed" : null,
    costText(place),
  ]
    .filter(Boolean)
    .join(" · ");
  return (
    <span
      title={title}
      className={cn(
        "inline-flex h-6 max-w-56 items-center gap-1.5 rounded-md border border-border/80 px-2 text-2xs text-muted-foreground [&_svg]:size-3",
        place.status !== "placed" && "border-dashed opacity-70",
        className,
      )}
      data-testid="sandbox-chip"
    >
      <Icon />
      <span className="truncate">{text}</span>
    </span>
  );
}
