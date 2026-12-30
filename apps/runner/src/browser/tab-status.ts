import type { CDPSession, Page, Request } from "playwright-core";

/** What a browser's own toolbar shows about a tab: whether it loads, and where it can go. */
export interface TabStatus {
  loading: boolean;
  canGoBack: boolean;
  canGoForward: boolean;
}

/** Whether a request is the tab's own page or one of its frames' (a frame can't always be told). */
export function isMainFrame(request: Request, page: Page): boolean {
  try {
    return request.frame() === page.mainFrame();
  } catch {
    // The request came before its frame was known: only a page's own first navigation does.
    return true;
  }
}

export const IDLE_TAB: TabStatus = { loading: false, canGoBack: false, canGoForward: false };

/**
 * Follow a tab's loading and history through its CDP session (the `Page` domain is on: the
 * dialog keeper enables it) and report every change. Works the same on both engines. A tab that
 * closes meanwhile just stops reporting.
 */
export async function watchTabStatus(
  connection: Promise<CDPSession>,
  onChange: (status: TabStatus) => void,
): Promise<void> {
  try {
    const cdp = await connection;
    const status = { ...IDLE_TAB };
    const { frameTree } = await cdp.send("Page.getFrameTree");
    let mainFrame = frameTree.frame.id;
    const loading = (value: boolean) => (event: { frameId: string }) => {
      if (event.frameId !== mainFrame || status.loading === value) return;
      status.loading = value;
      onChange({ ...status });
    };
    const readHistory = async () => {
      const { currentIndex, entries } = await cdp.send("Page.getNavigationHistory");
      // A tab starts blank: that isn't a page to go back to.
      const canGoBack = entries.slice(0, currentIndex).some((e) => e.url !== "about:blank");
      const canGoForward = currentIndex < entries.length - 1;
      if (canGoBack === status.canGoBack && canGoForward === status.canGoForward) return;
      Object.assign(status, { canGoBack, canGoForward });
      onChange({ ...status });
    };
    const moved = () => void readHistory().catch(() => undefined);
    cdp.on("Page.frameStartedLoading", loading(true));
    cdp.on("Page.frameStoppedLoading", loading(false));
    cdp.on("Page.frameNavigated", ({ frame }) => {
      if (frame.parentId) return;
      mainFrame = frame.id;
      moved();
    });
    cdp.on("Page.navigatedWithinDocument", moved);
    await readHistory();
  } catch {
    // The tab closed under us.
  }
}
