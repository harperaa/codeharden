import { Link } from "@tanstack/react-router";
import { LampCeiling } from "lucide-react";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { formatCombo, shortcut } from "@/lib/shortcuts";

/** What the Den's button says on hover, in the sidebar and in its narrow rail. */
export const denLabel = () => `Open the Den · ${formatCombo(shortcut("den").combo)}`;

/**
 * The way to the Den (§13), on the sidebar's top row: it changes the whole view rather than the
 * page, so it stands beside the app's name instead of among the places below. Always there, also
 * before there is a factory; the Den then says how to get one. The lamp lights under the pointer.
 */
export function DenButton() {
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <Link
          to="/den"
          className="group flex h-7 items-center gap-1.5 rounded-md border border-sidebar-border px-2 text-[13px] font-medium text-sidebar-foreground transition-colors hover:bg-sidebar-accent focus-visible:ring-2 focus-visible:ring-sidebar-ring focus-visible:outline-none pointer-coarse:h-10 pointer-coarse:px-3"
        >
          <LampCeiling
            aria-hidden
            className="size-4 text-muted-foreground transition-colors group-hover:text-primary group-focus-visible:text-primary"
          />
          Den
        </Link>
      </TooltipTrigger>
      <TooltipContent>{denLabel()}</TooltipContent>
    </Tooltip>
  );
}
