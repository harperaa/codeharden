import { useSyncExternalStore } from "react";
import type { Rooms } from "./live/rooms";

/**
 * While one project is shown, that something else needs the person: always in view, and quiet, because
 * it is only asked over there. It stands where the tutorial has its links.
 */
export function WaitingElsewhere({
  engine,
  onShow,
}: {
  engine: Rooms;
  onShow: (projectId: string | null) => void;
}) {
  // One string, so it is drawn again only when it says something else.
  const waiting = useSyncExternalStore(engine.subscribe, () =>
    JSON.stringify(engine.waitingElsewhere),
  );
  const places: Rooms["waitingElsewhere"] = JSON.parse(waiting);
  const [first] = places;
  if (!first) return null;
  const isOne = places.length === 1;
  return (
    <button
      type="button"
      className="absolute top-1.5 left-4 z-10 flex min-h-10 max-w-[calc(100%-2rem)] animate-in cursor-pointer items-center gap-2 rounded-md px-2 text-[13px] text-foreground/80 underline-offset-4 duration-700 [text-shadow:0_0_12px_var(--background),0_0_4px_var(--background)] fade-in hover:text-foreground hover:underline motion-reduce:animate-none max-md:bg-background/80"
      onClick={() => onShow(isOne ? first.id : null)}
      data-testid="den-waiting-elsewhere"
    >
      <span aria-hidden className="size-2 shrink-0 rounded-full bg-primary" />
      <span className="truncate">
        {isOne ? `${first.name} needs you` : `${places.length} other places need you`}
      </span>
    </button>
  );
}
