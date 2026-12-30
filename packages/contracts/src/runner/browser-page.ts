import { z } from "zod";

/** The tabs of a session's browser (§12.2), what they may open, and what an action changed. */

const BROWSER_URL_SCHEMES = new Set(["http:", "https:", "data:", "blob:"]);

/**
 * Whether a session's browser may open `raw` (an absolute URL), on either engine (§12.2): the web,
 * `about:blank`, `data:` documents (agents use them for test pages) and `blob:` URLs.
 * Browser-internal pages (`chrome://`, `devtools://`, `edge://`), local files (`file://`) and
 * `javascript:` are refused, whoever asks: the page, the toolbar or an agent. An agent's browser
 * tools need no approval, so a `file://` page would read what the permission rules guard.
 */
export function isAllowedBrowserUrl(raw: string): boolean {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return false;
  }
  if (url.protocol === "about:") return url.pathname === "blank" || url.pathname === "srcdoc";
  return BROWSER_URL_SCHEMES.has(url.protocol);
}

/** `C:\x`, `/x`, `./x`, `~/x`: a path on disk rather than an address. */
const LOCAL_PATH = /^(?:[a-z]:[\\/]|\\|\/(?!\/)|\.{1,2}[\\/]|~[\\/])/i;

/** What a typed address means as a URL: a bare `host[:port][/path]` is `http://`. */
export function completeBrowserUrl(input: string): string {
  const raw = input.trim();
  const hasScheme = /^[a-z][a-z0-9+.-]*:/i.test(raw) && !/^[^/:]+:\d+(\/|$)/.test(raw);
  return hasScheme ? raw : `http://${raw}`;
}

/**
 * Why a session's browser refuses to open `input` (an address as typed or passed by an agent),
 * or null when it may. The server and the runner both ask, so the rule holds with a runner that
 * is older than the server too.
 */
export function browserUrlProblem(input: string): string | null {
  const raw = input.trim();
  if (raw === "") return "URL is empty";
  if (/^(?:view-source:)?file:/i.test(raw) || LOCAL_PATH.test(raw)) {
    return "The session browser doesn't open files from disk (file:// or a path). Serve the folder over HTTP instead (the project's dev server, or any static file server) and open its http://localhost:<port> address.";
  }
  const url = completeBrowserUrl(raw);
  if (isAllowedBrowserUrl(url)) return null;
  try {
    return `URL scheme ${new URL(url).protocol} is not allowed`;
  } catch {
    return `Not a valid URL: ${raw.slice(0, 200)}`;
  }
}

/** Runner-assigned tab id, unique within a session's browser context (`t1`, `t2`, ...). */
export const BrowserTabId = z.string().min(1).max(100);
export type BrowserTabId = z.infer<typeof BrowserTabId>;

/** One tab of a session's browser context. */
export const BrowserTab = z.object({
  tabId: BrowserTabId,
  url: z.string(),
  title: z.string(),
  /** The tab shown in the panel and targeted when a command omits `tabId`. */
  active: z.boolean(),
  /** The page is loading. This and the next two are absent from older runners. */
  loading: z.boolean().optional(),
  /** There is a page to go back or forward to. */
  canGoBack: z.boolean().optional(),
  canGoForward: z.boolean().optional(),
});
export type BrowserTab = z.infer<typeof BrowserTab>;

/** Problems a page ran into: how many, and the first few as one line each (cut by the runner). */
export const BrowserProblems = z.object({
  count: z.int().positive(),
  first: z.array(z.string().max(1_000)).min(1).max(3),
});
export type BrowserProblems = z.infer<typeof BrowserProblems>;

/**
 * What an agent's action or navigation changed beyond the page's content, once the page settled:
 * only what did change is present, so the agent learns about a navigation, a new tab or an error
 * without asking for it.
 */
export const BrowserPageChanges = z.object({
  /** The address the tab is at now. */
  url: z.string().optional(),
  /** The page's title now. */
  title: z.string().optional(),
  /** Tabs the page opened (a popup, `target=_blank`). They stay in the background. */
  openedTabs: z.array(BrowserTab).max(20).optional(),
  /** The tab closed itself. */
  closed: z.literal(true).optional(),
  /** The page crashed: the tab is of no use any more, a new one is needed. */
  crashed: z.literal(true).optional(),
  /** New console errors and uncaught page errors, with secret-looking values hidden. */
  errors: BrowserProblems.optional(),
  /**
   * Requests that failed or answered with an HTTP error (`POST http://host/path -> 500`), without
   * their query, fragment and credentials.
   */
  failedRequests: BrowserProblems.optional(),
  /** File names of the downloads that started. */
  downloads: z.array(z.string().max(1_000)).max(10).optional(),
  /** The page was still waiting for a navigation or a request when the runner stopped waiting. */
  loading: z.literal(true).optional(),
});
export type BrowserPageChanges = z.infer<typeof BrowserPageChanges>;
