import { type BrowserAgentAction, completeBrowserUrl } from "@codeden/contracts";
import { ArrowLeft, ArrowRight, Bot, Camera, Plus, RotateCw, X } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { IconAction } from "@/components/common/icon-action";
import { useClient } from "@/lib/api";
import { ACTION_LABEL } from "@/lib/browser-action";
import { cn } from "@/lib/utils";
import { BrowserMenu } from "./browser-menu";
import { DevServerMenu } from "./dev-servers";
import type { ViewportMode } from "./use-panel-viewport";
import type { SessionBrowser } from "./use-session-browser";
import {
  isBlankTab,
  shortAddress,
  useSendScreenshot,
  useShownLoading,
  useToolbarRoom,
} from "./use-toolbar";

/** Toolbar buttons are 40px on touch screens. */
const touch = "touch:size-10";

/**
 * Back, forward, reload (stop while the page loads) and the address bar, then a screenshot for the
 * chat, a new tab and the menu. The line under it moves while the page loads. In a narrow panel
 * and on touch screens the address bar keeps the room, and the optional buttons are in the menu.
 */
export function BrowserToolbar({
  sessionId,
  browser,
  native = false,
  viewportMode,
  onViewportMode,
}: {
  sessionId: string;
  browser: SessionBrowser;
  native?: boolean;
  viewportMode: ViewportMode;
  onViewportMode: (mode: ViewportMode) => void;
}) {
  const client = useClient();
  const form = useRef<HTMLFormElement>(null);
  const room = useToolbarRoom(form);
  const compact = room === "compact";
  const tab = browser.activeTab;
  const loading = useShownLoading(tab?.loading ?? false);
  const screenshot = useSendScreenshot(sessionId, browser, native);

  const history = (action: "back" | "forward" | "reload" | "stop") =>
    void browser.run("Navigation failed", () =>
      client.browser.history(sessionId, action, tab?.tabId),
    );
  const newTab = () =>
    void browser.run("Couldn't open a tab", () => client.browser.newTab(sessionId));

  return (
    <form
      ref={form}
      onSubmit={(e) => e.preventDefault()}
      className="relative flex h-10 shrink-0 items-center gap-0.5 border-b border-border px-2 touch:h-12"
    >
      <IconAction
        type="button"
        label="Back"
        className={touch}
        disabled={tab?.canGoBack === false}
        onClick={() => history("back")}
      >
        <ArrowLeft />
      </IconAction>
      {/* Without room to spare it shows only when there is a page to go forward to. */}
      {!(compact && tab?.canGoForward === false) && (
        <IconAction
          type="button"
          label="Forward"
          className={touch}
          disabled={tab?.canGoForward === false}
          onClick={() => history("forward")}
        >
          <ArrowRight />
        </IconAction>
      )}
      <IconAction
        type="button"
        label={loading ? "Stop loading" : "Reload"}
        className={touch}
        onClick={() => history(loading ? "stop" : "reload")}
      >
        {loading ? <X /> : <RotateCw />}
      </IconAction>
      <AddressBar key={tab?.tabId} sessionId={sessionId} browser={browser} devServers={!compact} />
      {browser.agentActing && (
        <AgentActingChip action={browser.agentAction} words={room === "roomy"} />
      )}
      {!compact && (
        <>
          <IconAction
            type="button"
            label="Add screenshot to message"
            disabled={screenshot.sending}
            onClick={() => void screenshot.send()}
          >
            <Camera />
          </IconAction>
          {/* With more tabs open, the tab strip has it. */}
          {browser.tabs.length < 2 && (
            <IconAction type="button" label="New tab" onClick={newTab}>
              <Plus />
            </IconAction>
          )}
        </>
      )}
      <BrowserMenu
        sessionId={sessionId}
        browser={browser}
        native={native}
        compact={compact}
        viewportMode={viewportMode}
        onViewportMode={onViewportMode}
        onNewTab={newTab}
        onScreenshot={() => void screenshot.send()}
        className={touch}
      />
      {loading && (
        <span
          role="progressbar"
          aria-label="Loading the page"
          className="pointer-events-none absolute inset-x-0 bottom-0 h-0.5 animate-pulse bg-muted-foreground/60 motion-reduce:animate-none"
        />
      )}
    </form>
  );
}

/** The page's address, to read or replace. Enter opens it, Escape puts the page's own back. */
function AddressBar({
  sessionId,
  browser,
  devServers,
}: {
  sessionId: string;
  browser: SessionBrowser;
  devServers: boolean;
}) {
  const client = useClient();
  const tab = browser.activeTab;
  // A new tab is empty, not "about:blank".
  const current = !tab || isBlankTab(tab) ? "" : tab.url;
  /** What is being typed; null at rest, when the page's own address shows. */
  const [draft, setDraft] = useState<string | null>(null);
  /** The address on its way, shown until the tab is somewhere else: there, or redirected. */
  const [opening, setOpening] = useState<string | null>(null);
  // biome-ignore lint/correctness/useExhaustiveDependencies: a new address ends it.
  useEffect(() => setOpening(null), [current]);
  const input = useRef<HTMLInputElement>(null);

  // Focusing shows the whole address, all of it selected, ready to replace or copy.
  const editing = draft !== null;
  useEffect(() => {
    if (editing) input.current?.select();
  }, [editing]);

  const open = () => {
    const target = draft?.trim();
    input.current?.blur();
    if (!target) return;
    // As it will be asked for: `bank.com` opens without encryption, and says so while it loads.
    const address = completeBrowserUrl(target);
    setOpening(address);
    void browser
      .run("Couldn't open the page", () => client.browser.navigate(sessionId, target, tab?.tabId))
      .then(() => setOpening((now) => (now === address ? null : now)));
  };

  return (
    <div className="relative mx-1 min-w-0 flex-1">
      <input
        ref={input}
        value={draft ?? shortAddress(opening ?? current)}
        onFocus={() => setDraft(current)}
        onBlur={() => setDraft(null)}
        onChange={(e) => setDraft(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Enter" && !e.nativeEvent.isComposing) open();
          else if (e.key === "Escape") e.currentTarget.blur();
        }}
        title={editing ? undefined : current || undefined}
        aria-label="Address"
        inputMode="url"
        enterKeyHint="go"
        autoComplete="off"
        autoCapitalize="none"
        spellCheck={false}
        placeholder="Enter an address, like localhost:5173"
        className={cn(
          "h-7 w-full rounded-md border border-border bg-background/60 pl-2 font-mono text-2xs outline-none focus:border-ring touch:h-10 touch:font-sans",
          devServers ? "pr-7" : "pr-2",
        )}
      />
      {devServers && (
        <DevServerMenu
          sessionId={sessionId}
          browser={browser}
          className="absolute inset-y-0.5 right-0.5 size-6 [&_svg]:size-3.5"
        />
      )}
    </div>
  );
}

/** Shown while an agent drives the browser; your own input still goes straight to the page. */
function AgentActingChip({ action, words }: { action?: BrowserAgentAction; words: boolean }) {
  const doing = action ? ACTION_LABEL[action] : "Agent active";
  return (
    <span
      data-testid="browser-agent-acting"
      role="status"
      title={`${doing}. An agent is using this browser. You can still click and type; both go to the page.`}
      className={cn(
        "mr-1 flex h-6 shrink-0 items-center gap-1.5 rounded-full border border-status-running/40 bg-status-running/10 text-3xs font-medium text-status-running",
        words ? "px-2" : "w-6 justify-center",
      )}
    >
      <Bot className="size-3" />
      <span className={words ? undefined : "sr-only"}>{doing}</span>
    </span>
  );
}
