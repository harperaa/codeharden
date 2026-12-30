import { Camera, Code2, ExternalLink, Monitor, MoreHorizontal, Plus, X } from "lucide-react";
import type { ReactNode } from "react";
import { IconAction } from "@/components/common/icon-action";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { VIEWPORTS } from "@/lib/browser-input";
import { platform } from "@/lib/platform";
import { DevServerSubmenu } from "./dev-servers";
import type { ViewportMode } from "./use-panel-viewport";
import type { SessionBrowser } from "./use-session-browser";
import { webAddress } from "./use-toolbar";

/** A menu entry the size of the others, and of a finger on a touch screen. */
const item = "text-xs touch:min-h-10";

/**
 * What the toolbar has no button for: opening the page elsewhere, the page's size (or DevTools,
 * for a native view, which has the panel's size) and closing the browser. A `compact` toolbar
 * leaves its optional buttons here too, by name.
 */
export function BrowserMenu({
  sessionId,
  browser,
  native,
  compact,
  viewportMode,
  onViewportMode,
  onNewTab,
  onScreenshot,
  className,
}: {
  sessionId: string;
  browser: SessionBrowser;
  native: boolean;
  compact: boolean;
  viewportMode: ViewportMode;
  onViewportMode: (mode: ViewportMode) => void;
  onNewTab: () => void;
  onScreenshot: () => void;
  className?: string;
}) {
  const address = webAddress(browser.activeTab?.url);
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <IconAction type="button" label="Browser options" className={className}>
          <MoreHorizontal />
        </IconAction>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-56">
        {compact && (
          <>
            <Item icon={<Plus />} onSelect={onNewTab}>
              New tab
            </Item>
            <Item icon={<Camera />} onSelect={onScreenshot}>
              Add screenshot to message
            </Item>
            <DevServerSubmenu sessionId={sessionId} browser={browser} />
          </>
        )}
        <Item
          icon={<ExternalLink />}
          disabled={!address}
          onSelect={() => address && platform.openExternal(address)}
        >
          Open in my browser
        </Item>
        {native && (
          <Item icon={<Code2 />} onSelect={() => platform.nativeBrowser?.inspect(sessionId)}>
            Inspect page
          </Item>
        )}
        <DropdownMenuSeparator />
        {!native && (
          <>
            <ViewportItems
              mode={viewportMode}
              onMode={onViewportMode}
              applied={browser.viewport?.mine ? browser.viewport : null}
            />
            <DropdownMenuSeparator />
          </>
        )}
        <DropdownMenuItem
          className={item}
          variant="destructive"
          onSelect={() => void browser.closeBrowser()}
        >
          <X /> Close browser
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

function Item({
  icon,
  children,
  ...props
}: {
  icon: ReactNode;
  children: ReactNode;
  disabled?: boolean;
  onSelect: () => void;
}) {
  return (
    <DropdownMenuItem className={item} {...props}>
      {icon} {children}
    </DropdownMenuItem>
  );
}

/** Fit to panel, or a fixed device size (screencast only: a native view has the panel's size). */
function ViewportItems({
  mode,
  onMode,
  applied,
}: {
  mode: ViewportMode;
  onMode: (mode: ViewportMode) => void;
  /** The applied size when the page follows this panel. */
  applied: { width: number; height: number } | null;
}) {
  const select = (id: string) => {
    if (id === "fit" || VIEWPORTS.some((v) => v.id === id)) onMode(id as ViewportMode);
  };
  return (
    <>
      <DropdownMenuLabel className="flex items-center gap-2 text-2xs">
        <Monitor className="size-3.5" /> Page size
      </DropdownMenuLabel>
      <DropdownMenuRadioGroup value={mode} onValueChange={select}>
        <DropdownMenuRadioItem value="fit" className={item}>
          Fit to panel
          {mode === "fit" && applied && <Size {...applied} />}
        </DropdownMenuRadioItem>
        {VIEWPORTS.map((v) => (
          <DropdownMenuRadioItem key={v.id} value={v.id} className={item}>
            {v.label}
            <Size width={v.width} height={v.height} />
          </DropdownMenuRadioItem>
        ))}
      </DropdownMenuRadioGroup>
    </>
  );
}

const Size = ({ width, height }: { width: number; height: number }) => (
  <span className="ml-auto font-mono text-3xs text-muted-foreground">
    {width}×{height}
  </span>
);
