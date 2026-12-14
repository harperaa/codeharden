import type { HardenPlacement, ProjectExecutionBackend } from "@codeden/contracts";
import { Link } from "@tanstack/react-router";
import { Check, ChevronDown, Info } from "lucide-react";
import type { ComponentProps } from "react";
import { TRIGGER_CLASS } from "@/components/composer/model-picker/trigger";
import { Button } from "@/components/ui/button";
import { DropdownMenuItem, DropdownMenuSeparator } from "@/components/ui/dropdown-menu";
import { cn } from "@/lib/utils";
import { fixLink, hourlyText, networkText, PLACE_ICON, placeDetail } from "./place-text";

/** The menu's width: the composer's on a phone, never wider than the screen. */
export const PLACE_MENU_CLASS = "w-[min(21rem,calc(100vw-1.5rem))]";

/** The picker's button: the place's icon and name, and a short detail when there is room. */
export function PlaceTrigger({
  place,
  detail,
  className,
  ...props
}: ComponentProps<"button"> & {
  place: Pick<HardenPlacement, "label" | "where"> & { available?: boolean };
  /** Shown beside the name from the small breakpoint up (a region, the time left). */
  detail?: string | null;
}) {
  const Icon = PLACE_ICON[place.where];
  return (
    <Button
      variant="ghost"
      size="sm"
      className={cn(TRIGGER_CLASS, "max-w-[13rem] min-w-0", className)}
      aria-label={`Runs on: ${place.label}${detail ? `, ${detail}` : ""}`}
      data-testid="runs-on-trigger"
      {...props}
    >
      <Icon
        className={cn("size-3.5 shrink-0", place.available === false && "text-status-waiting")}
      />
      <span className="min-w-0 truncate">{place.label}</span>
      {detail && (
        <span className="hidden shrink-0 text-muted-foreground/70 sm:inline">· {detail}</span>
      )}
      <ChevronDown className="size-3 shrink-0 opacity-60" />
    </Button>
  );
}

/**
 * The places as menu items: each with its region and size, its hourly estimate and its network;
 * one that can't be chosen is listed, disabled, with the reason, and the fix as a link to the
 * page where it is done.
 */
export function PlaceItems({
  placements,
  value,
  projectId,
  onSelect,
}: {
  placements: HardenPlacement[];
  /** The place that is checked. */
  value: ProjectExecutionBackend | null;
  projectId: string | null;
  onSelect: (place: HardenPlacement) => void;
}) {
  return (
    <>
      {placements.map((place) => {
        const Icon = PLACE_ICON[place.where];
        const detail = placeDetail(place);
        const link = place.available ? null : fixLink(place.fixPage, projectId);
        const lines = place.available
          ? [hourlyText(place.hourlyUsd), place.reason, networkText(place.network)]
          : [place.reason];
        return (
          <div key={place.backend} data-testid={`runs-on-place-${place.backend}`}>
            <DropdownMenuItem
              disabled={!place.available}
              onSelect={() => onSelect(place)}
              className="items-start py-1.5"
              data-available={place.available}
            >
              <Icon className="mt-0.5 size-4" />
              <span className="min-w-0 flex-1">
                <span className="flex items-baseline justify-between gap-2">
                  <span className="truncate text-[13px]">{place.label}</span>
                  {detail && (
                    <span className="shrink-0 text-2xs text-muted-foreground">{detail}</span>
                  )}
                </span>
                {lines.filter(Boolean).map((line) => (
                  <span key={line} className="block text-2xs text-muted-foreground">
                    {line}
                  </span>
                ))}
              </span>
              {place.backend === value && <Check className="mt-0.5 size-3.5" />}
            </DropdownMenuItem>
            {link && (
              <DropdownMenuItem
                asChild
                className="py-1 pl-8 text-2xs text-primary underline-offset-2 hover:underline"
              >
                <Link {...link} data-testid={`runs-on-fix-${place.backend}`}>
                  {place.fix ?? (place.fixPage === "sandboxes" ? "Settings › Sandboxes" : "Open")}
                </Link>
              </DropdownMenuItem>
            )}
            {!link && !place.available && place.fix && (
              <p className="px-2 pb-1.5 pl-8 text-2xs text-muted-foreground">{place.fix}</p>
            )}
          </div>
        );
      })}
    </>
  );
}

/** The line under the list: what doesn't come along to a sandbox. */
export function PlaceNotice({ notice }: { notice: string }) {
  return (
    <>
      <DropdownMenuSeparator />
      <p
        className="flex gap-1.5 px-2 py-1.5 text-2xs leading-relaxed text-muted-foreground"
        data-testid="runs-on-notice"
      >
        <Info className="mt-0.5 size-3 shrink-0" />
        {notice}
      </p>
    </>
  );
}
