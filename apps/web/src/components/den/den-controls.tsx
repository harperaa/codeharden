import type { DenWorldId } from "@codeden/contracts";
import { ArrowUpRight, Settings } from "lucide-react";
import { createPortal } from "react-dom";
import { useRoomy } from "@/components/factory-view/hooks";
import { DenSettings } from "@/components/on-demand";
import { Button } from "@/components/ui/button";
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetTitle,
  SheetTrigger,
} from "@/components/ui/sheet";
import type { WorldSetting } from "./model/engine";
import type { Instead } from "./use-world";

export interface DenControlsProps {
  /** The element every world places where it belongs (`WorldHost.controls`). */
  into: HTMLElement;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  world: DenWorldId | "plain";
  onWorld: (world: DenWorldId) => void;
  /** Why another world than the chosen one is shown, and the way back. */
  instead?: Instead | null;
  worldSettings: WorldSetting[];
  openFullApp: () => void;
  /** The example of the introduction: the person's own factories have no place in its panel. */
  example?: boolean;
  /** Shows the introduction again. */
  onReplay?: () => void;
  /** Closes the panel, after something in it that goes on in the conversation. */
  closePanel?: () => void;
  /** The one factory the Den shows; null: all of them. */
  factory?: string | null;
}

/**
 * The Den's one control besides its stop: a cog. Behind it is everything else: the world, its
 * sound, the factories and the way to the full app. The panel leaves the world in view beside it,
 * so a new world shows at once; on phones it comes up as a sheet. What it holds loads with it.
 */
export function DenControls({ into, open, onOpenChange, openFullApp, ...panel }: DenControlsProps) {
  const roomy = useRoomy();
  return (
    <Sheet open={open} onOpenChange={onOpenChange} modal={false}>
      {createPortal(
        <SheetTrigger
          className="inline-flex size-10 cursor-pointer items-center justify-center rounded-full"
          aria-label="Settings"
          title="Settings"
          data-testid="den-settings"
          data-part="cog"
        >
          <Settings aria-hidden className="size-4.5" />
        </SheetTrigger>,
        into,
      )}
      <SheetContent
        side={roomy ? "right" : "bottom"}
        className="gap-0 overscroll-contain data-[side=bottom]:h-[85dvh] data-[side=bottom]:rounded-t-2xl data-[side=right]:w-[25rem] data-[side=right]:sm:max-w-none"
        data-testid="den-settings-panel"
      >
        {/* The way out is always in view, however far the settings below are scrolled. */}
        <div className="flex items-center justify-between pt-2.5 pr-13 pb-1 pl-5">
          <SheetTitle>Settings</SheetTitle>
          <Button variant="ghost" className="h-10" onClick={openFullApp} data-part="full-app">
            Open full app <ArrowUpRight />
          </Button>
        </div>
        <SheetDescription className="sr-only">
          How the Den looks, and how each factory works
        </SheetDescription>
        <div className="min-h-0 flex-1 overflow-y-auto px-5 pb-8 scroll-thin">
          <DenSettings {...panel} />
        </div>
      </SheetContent>
    </Sheet>
  );
}
