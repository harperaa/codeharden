import type { ReactNode } from "react";
import type { TurnState } from "@/lib/transcript/reducer";
import { cn } from "@/lib/utils";
import { useMinuteClock } from "./clock";
import { messageTime } from "./format";

/**
 * A timestamp in the conversation: `6:49 PM (3 min ago)`, the full date and zone on hover, in a
 * `<time>` element. The time comes from the stored event, never from the page's clock, which
 * only moves the "ago" part; without a stored time nothing is rendered. In a container narrower
 * than 16rem only the "ago" part is shown, unless `always` (for a place with no container).
 */
export function Timestamp({
  at,
  prefix,
  always,
  className,
}: {
  at: string | null | undefined;
  prefix?: string;
  always?: boolean;
  className?: string;
}) {
  const now = useMinuteClock();
  const t = messageTime(at, now);
  if (!t) return null;
  return (
    <time
      dateTime={t.dateTime}
      title={t.full}
      className={cn("whitespace-nowrap tabular-nums", className)}
    >
      {prefix}
      <span className={always ? undefined : "hidden @[16rem]:inline"}>{t.time} </span>(
      <span data-relative>{t.relative}</span>)
    </time>
  );
}

/** A user's message with its time under it, on the right like the bubble. */
export function UserMessageTime({ at, children }: { at: string | undefined; children: ReactNode }) {
  return (
    <div className="@container">
      {children}
      {at && (
        <div className="mt-1 flex justify-end text-3xs text-muted-foreground/70">
          <Timestamp at={at} />
        </div>
      )}
    </div>
  );
}

/**
 * The width from which the turn line holds its time on the same row (else it's above): wide
 * enough for today's time on both ends and a summary with its cost. A longer time (another day)
 * on a line just past it is cut with an ellipsis, the same on both ends, so the summary stays
 * centred and nothing overlaps; the tooltip keeps the full date.
 */
const INLINE = "hidden @[30rem]:block";

/**
 * The turn line with the time the agent finished at its left end. On a narrow line the time gets
 * its own row above it; on a wide one `TurnEndTime` puts it in the line itself.
 */
export function TurnLine({ turn, children }: { turn: TurnState; children: ReactNode }) {
  return (
    <div className="@container">
      {turn.completedAt && (
        <div className="pt-1 text-3xs text-muted-foreground/70 @[30rem]:hidden">
          <Timestamp at={turn.completedAt} />
        </div>
      )}
      {children}
    </div>
  );
}

/**
 * The time at the left end of a wide turn line. `spacer` is the same text, unseen, at the right
 * end, so the line's summary stays centred whatever the time's length.
 */
export function TurnEndTime({ turn, spacer }: { turn: TurnState; spacer?: boolean }) {
  if (!turn.completedAt) return null;
  return (
    <span className={cn(INLINE, "min-w-0 truncate", spacer && "invisible")} aria-hidden={spacer}>
      <Timestamp at={turn.completedAt} />
    </span>
  );
}

/** "· started 6:49 PM (2 min ago)" beside a running turn's "Working". */
export function TurnStartedTime({ startedAt }: { startedAt: string }) {
  return <Timestamp at={startedAt} prefix="· started " always />;
}
