/**
 * Waiting for the page to react to an agent's action (§12.2), so the next snapshot shows the
 * result instead of the moment before it. The page has settled when its DOM has been quiet for
 * `QUIET_MS` and every request the action started has been answered. Every wait is capped: a page
 * that never rests (a ticker, a stream, a slow server) only costs the cap.
 */

/** The DOM counts as settled after this long without a change: past most debounces. */
export const QUIET_MS = 250;
/** The same for the network: a little less, so one quiet window of the DOM covers both. */
const NETWORK_QUIET_MS = 200;
/** Longest wait for a DOM that keeps changing on its own. */
export const DOM_MAX_MS = 1_500;
/** Longest wait after an action that doesn't navigate, and for a page after it navigated. */
export const SETTLE_MAX_MS = 3_000;
/** Longest wait for a navigation the action started to reach its new page (a slow first build). */
export const NAVIGATION_MAX_MS = 10_000;

/** What the settle loop needs to know about a page and what an action set off in it. */
export interface PageActivity {
  /** The tab closed, or a dialog paused its page: there is nothing to wait for. */
  interrupted(): boolean;
  /** A navigation started that hasn't reached its new page yet. */
  navigating(): boolean;
  /** Requests started since the action that have no answer yet. */
  openRequests(): number;
  /** Milliseconds since a request or navigation of the action last moved on. */
  networkQuietFor(): number;
  /** Resolves when the DOM is quiet, or after `maxMs`. Never rejects. */
  domQuiet(maxMs: number): Promise<void>;
  /** Resolves when a navigation or request moves on, or after `maxMs`. Never rejects. */
  progress(maxMs: number): Promise<void>;
}

/**
 * Wait until the page settles. Returns false when it was still waiting for a navigation or a
 * request at the cap, so the agent hears that the page is still loading.
 */
export async function waitUntilSettled(
  page: PageActivity,
  now: () => number = () => performance.now(),
): Promise<boolean> {
  const started = now();
  let deadline = started + SETTLE_MAX_MS;
  let navigating = false;
  for (;;) {
    await page.domQuiet(Math.min(DOM_MAX_MS, Math.max(0, deadline - now())));
    while (!page.interrupted() && (page.navigating() || page.openRequests() > 0)) {
      if (page.navigating()) {
        navigating = true;
        deadline = started + NAVIGATION_MAX_MS;
      } else if (navigating) {
        // The new page is here: it gets the time any action gets, not the rest of the long wait.
        navigating = false;
        deadline = now() + SETTLE_MAX_MS;
      }
      const left = deadline - now();
      if (left <= 0) return false;
      await page.progress(left);
    }
    if (page.interrupted()) return true;
    // An answer changes the page and may start more requests: look again after the last one.
    if (page.networkQuietFor() >= NETWORK_QUIET_MS || now() >= deadline) return true;
  }
}
