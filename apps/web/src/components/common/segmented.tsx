import type { ReactNode } from "react";
import { cn } from "@/lib/utils";

export interface Segment<T extends string> {
  id: T;
  label: ReactNode;
  count?: number;
  /** The count is things that wait on you. */
  attention?: boolean;
}

/** Switches between views of the same page. For places to go, use `TabNav`. */
export function Segmented<T extends string>({
  label,
  value,
  segments,
  onChange,
  className,
}: {
  label: string;
  value: T;
  segments: Segment<T>[];
  onChange: (id: T) => void;
  className?: string;
}) {
  return (
    <fieldset
      aria-label={label}
      className={cn(
        "flex w-fit max-w-full min-w-0 items-center gap-0.5 overflow-x-auto rounded-lg bg-muted/70 p-0.5 [scrollbar-width:none]",
        className,
      )}
    >
      {segments.map((s) => (
        <button
          key={s.id}
          type="button"
          aria-pressed={value === s.id}
          onClick={() => onChange(s.id)}
          className={cn(
            "flex h-7 shrink-0 items-center gap-1.5 rounded-[calc(var(--radius)-3px)] px-3 text-[13px] whitespace-nowrap transition-colors outline-none focus-visible:ring-2 focus-visible:ring-ring pointer-coarse:h-10",
            value === s.id
              ? "bg-background font-medium text-foreground shadow-xs dark:bg-accent"
              : "text-muted-foreground hover:text-foreground",
          )}
        >
          {s.label}
          {/* Read out as two words. */ " "}
          {s.count !== undefined && (
            <span
              className={cn(
                "text-xs font-normal tabular-nums",
                s.attention && s.count > 0 ? "text-status-waiting" : "text-muted-foreground",
              )}
            >
              {s.count}
            </span>
          )}
        </button>
      ))}
    </fieldset>
  );
}
