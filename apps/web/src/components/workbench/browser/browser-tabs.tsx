import { Loader2, Plus, X } from "lucide-react";
import { IconAction } from "@/components/common/icon-action";
import { useClient } from "@/lib/api";
import { cn } from "@/lib/utils";
import type { SessionBrowser } from "./use-session-browser";
import { isBlankTab } from "./use-toolbar";

/** The browser's tabs above its toolbar, with a button for a new one. Hidden for a single tab. */
export function BrowserTabs({
  sessionId,
  browser,
}: {
  sessionId: string;
  browser: SessionBrowser;
}) {
  const client = useClient();
  if (browser.tabs.length < 2) return null;
  return (
    <div className="flex h-8 shrink-0 items-end border-b border-border bg-muted/30 pl-2 touch:h-11">
      <div
        className="flex min-w-0 items-end gap-0.5 overflow-x-auto scroll-thin"
        role="tablist"
        aria-label="Browser tabs"
      >
        {browser.tabs.map((t) => {
          const blank = isBlankTab(t);
          const name = blank ? "New tab" : t.title || t.url;
          return (
            <div
              key={t.tabId}
              className={cn(
                "group flex h-7 max-w-44 min-w-24 items-center gap-1 rounded-t-md border border-b-0 pl-2 text-2xs touch:h-10",
                t.active
                  ? "border-border bg-background text-foreground"
                  : "border-transparent text-muted-foreground hover:bg-accent/50",
              )}
            >
              {t.loading && (
                <Loader2 className="size-3 shrink-0 animate-spin motion-reduce:animate-none" />
              )}
              <button
                type="button"
                role="tab"
                aria-selected={t.active}
                onClick={() =>
                  void browser.run("Couldn't switch tabs", () =>
                    client.browser.activateTab(sessionId, t.tabId),
                  )
                }
                className="h-full min-w-0 flex-1 truncate text-left"
                title={blank ? undefined : t.url}
              >
                {name}
              </button>
              <button
                type="button"
                aria-label={`Close ${name}`}
                onClick={() =>
                  void browser.run("Couldn't close the tab", () =>
                    client.browser.closeTab(sessionId, t.tabId),
                  )
                }
                className={cn(
                  "mr-1 flex size-4 shrink-0 items-center justify-center rounded hover:bg-accent focus-visible:opacity-100 touch:mr-0 touch:size-10 touch:opacity-100",
                  !t.active && "opacity-0 group-hover:opacity-100",
                )}
              >
                <X className="size-3" />
              </button>
            </div>
          );
        })}
      </div>
      <IconAction
        type="button"
        label="New tab"
        className="mx-0.5 mb-0.5 touch:mb-0 touch:size-10"
        onClick={() =>
          void browser.run("Couldn't open a tab", () => client.browser.newTab(sessionId))
        }
      >
        <Plus />
      </IconAction>
    </div>
  );
}
