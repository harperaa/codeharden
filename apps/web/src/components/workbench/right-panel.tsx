import { X } from "lucide-react";
import { useEffect, useState } from "react";
import { DiffPanel, FilesPanel, TerminalView } from "@/components/on-demand";
import { Button } from "@/components/ui/button";
import { useSession } from "@/lib/queries";
import { cn } from "@/lib/utils";
import { type RightTab, useLayoutStore } from "@/stores/layout";
import { BrowserPanel } from "./browser-panel";
import { ChildThreadPanel } from "./child-thread-panel";
import { DetailsPanel } from "./details-panel";
import { GitHubPanel } from "./github-panel";
import { SystemUsageStrip } from "./system-usage";

const TABS: { id: RightTab; label: string; title?: string }[] = [
  { id: "diff", label: "Changes" },
  { id: "files", label: "Files" },
  { id: "browser", label: "Browser" },
  { id: "terminal", label: "Terminal" },
  { id: "github", label: "GitHub", title: "Issue and pull request" },
  { id: "details", label: "Details" },
];

/**
 * Right panel (§13): diff, files, browser, terminal, issue/PR, details, and subagent threads.
 * With `slideIn`, it slides in from the right when it opens (not when the page loads open).
 */
export function RightPanel({
  sessionId,
  width,
  slideIn,
}: {
  sessionId: string;
  width: number | string;
  slideIn?: boolean;
}) {
  const [slide] = useState(() => Boolean(slideIn) && useLayoutStore.getState().rightSlideIn);
  useEffect(() => {
    if (useLayoutStore.getState().rightSlideIn) useLayoutStore.setState({ rightSlideIn: false });
  }, []);
  const tab = useLayoutStore((s) => s.rightTab);
  const openTab = useLayoutStore((s) => s.openRightTab);
  const toggleRight = useLayoutStore((s) => s.toggleRight);
  const child = useLayoutStore((s) => s.childThread);
  const session = useSession(sessionId);
  const showChild = child && child.sessionId === sessionId;
  const active = tab === "thread" && !showChild ? "diff" : tab;
  const systemUsage = useLayoutStore((s) => s.systemUsageVisible);

  return (
    <aside
      style={{ width }}
      className={cn(
        "flex h-full shrink-0 flex-col bg-panel",
        slide &&
          "animate-in fade-in-0 slide-in-from-right duration-300 ease-out motion-reduce:animate-none",
      )}
    >
      <div className="flex h-[var(--page-bar)] shrink-0 items-center gap-1 border-b border-border pr-2 pl-3">
        <div
          className="flex min-w-0 flex-1 items-center gap-0.5 overflow-x-auto [scrollbar-width:none]"
          role="tablist"
        >
          {showChild && (
            <TabButton
              active={active === "thread"}
              onClick={() => openTab("thread")}
              label="Subagent"
            />
          )}
          {TABS.map((t) => (
            <TabButton
              key={t.id}
              active={active === t.id}
              onClick={() => openTab(t.id)}
              label={t.label}
              title={t.title}
            />
          ))}
        </div>
        <Button
          variant="ghost"
          size="icon-sm"
          className="shrink-0 text-muted-foreground"
          onClick={() => toggleRight(false)}
          aria-label="Close panel"
        >
          <X />
        </Button>
      </div>
      <div className="relative min-h-0 flex-1">
        {active === "diff" && <DiffPanel sessionId={sessionId} />}
        {active === "files" && <FilesPanel sessionId={sessionId} />}
        {active === "browser" && <BrowserPanel sessionId={sessionId} />}
        {active === "terminal" && <TerminalView key={sessionId} sessionId={sessionId} />}
        {active === "github" && <GitHubPanel sessionId={sessionId} />}
        {active === "details" && session && <DetailsPanel session={session} />}
        {active === "thread" && showChild && (
          <ChildThreadPanel
            key={`${child.threadId}:${child.focusItemId ?? ""}`}
            sessionId={sessionId}
            threadId={child.threadId}
            focusItemId={child.focusItemId}
            itemId={child.itemId}
          />
        )}
      </div>
      {systemUsage && <SystemUsageStrip />}
    </aside>
  );
}

/** Scrolls the open tab into view in a narrow panel; a stable ref callback, so only when it opens. */
function reveal(el: HTMLElement | null) {
  el?.scrollIntoView({ block: "nearest", inline: "nearest" });
}

function TabButton({
  active,
  onClick,
  label,
  title,
}: {
  active: boolean;
  onClick: () => void;
  label: string;
  title?: string;
}) {
  return (
    <button
      type="button"
      role="tab"
      ref={active ? reveal : undefined}
      aria-selected={active}
      title={title}
      onClick={onClick}
      className={cn(
        "flex h-7 shrink-0 items-center rounded-md px-2 text-[13px] text-muted-foreground transition-colors outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring pointer-coarse:h-10 pointer-coarse:px-3",
        active && "bg-accent font-medium text-foreground",
      )}
    >
      {label}
    </button>
  );
}
