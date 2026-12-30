import type {
  BrowserEngine,
  BrowserHandoffTab,
  BrowserInput,
  BrowserTab,
  RunnerStream,
} from "@codeden/contracts";
import type { BrowserContext, CDPSession, Dialog, Page } from "playwright-core";
import { CommandError } from "../errors";
import { Acting } from "./acting";
import { DialogKeeper } from "./dialogs";
import { failNavigation, isDownload } from "./failure";
import { InputForwarder } from "./input";
import { BrowserLogs } from "./logs";
import { Looks } from "./looks";
import { type FrameStream, Screencast } from "./screencast";
import { IDLE_TAB, isMainFrame, type TabStatus, watchTabStatus } from "./tab-status";
import { normalizeUrl } from "./urls";
import {
  deviceMetricsParams,
  fitViewport,
  framePixels,
  sameViewport,
  type ViewportMetrics,
} from "./viewport";

export interface BrowserSessionOptions {
  sessionId: string;
  /** Created with `viewport: null`: the session emulates the viewport itself over CDP. */
  context: BrowserContext;
  viewport: ViewportMetrics;
  stream: (data: RunnerStream) => void;
  /** Timeout for navigations, waits, snapshots and screenshots. */
  timeoutMs: number;
  /**
   * How long an agent's action waits for its element to be visible, enabled and uncovered.
   * Default `ACTION_TIMEOUT_MS`.
   */
  actionTimeoutMs?: number;
  /**
   * `native`: the tabs are the desktop app's views behind its CDP relay (§17 Phase 2). Their
   * size follows the desktop panel, so the session never emulates a viewport. Default `runner`.
   */
  engine?: BrowserEngine;
  /** Native only: drop the relay connection (the views stay in the app). */
  disconnect?: () => Promise<void>;
  /** Page dialogs nobody answers are dismissed after this long. Default `DIALOG_TIMEOUT_MS`. */
  dialogTimeoutMs?: number;
  /** The session had a browser before this one, so its tab ids and refs start over. */
  reopened?: boolean;
}

/**
 * Much shorter than a navigation: an element that is still covered or disabled after this long
 * usually stays so, and the agent does better knowing why than waiting.
 */
export const ACTION_TIMEOUT_MS = 5_000;

/** Native tabs that close within this long of each other count as one disconnect. */
const NATIVE_CLOSE_SETTLE_MS = 100;
/** How long a measured native view size is trusted for mapping a viewer's pointer input. */
const NATIVE_MEASURE_MS = 1_000;
/** Screencast frame cap for native views: their size is the desktop panel's, up to 4K-class. */
const nativeFrame = () => framePixels(fitViewport({ width: 3840, height: 2400 }));

/** Reading a title gives up after this long: it is a detail, and the page may be busy. */
const TITLE_TIMEOUT_MS = 500;

/** Measuring a native view gives up after this long (the page may be stuck in a script). */
const NATIVE_MEASURE_TIMEOUT_MS = 2_000;

function withTimeout<T>(promise: Promise<T>, ms: number): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  return Promise.race([
    promise,
    new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new Error(`timed out after ${ms}ms`)), ms);
    }),
  ]).finally(() => clearTimeout(timer));
}

interface TabState {
  tabId: string;
  page: Page;
  status: TabStatus;
  /** The last address that didn't load: what the browser's own error page stands for. */
  failedUrl?: string;
  cdp?: Promise<CDPSession>;
  /** Settles once the session's viewport is emulated on the tab. */
  sized: Promise<void>;
}

/** The page's title. While one is on its way Playwright answers "Loading <url>": then `known`. */
async function pageTitle(page: Page, known: string): Promise<string> {
  const title = await page.title();
  return /^Loading [a-z]+:/.test(title) ? known : title;
}

/** A tab's address; where a page didn't load, the one it stands for instead of the error page's. */
function urlOf({ page, failedUrl }: TabState): string {
  const url = page.url();
  return url.startsWith("chrome-error:") ? (failedUrl ?? "about:blank") : url;
}

/**
 * One CodeDen session's isolated browser context (§12.2): its tabs, the active tab the
 * panel shows, the screencast, input forwarding and bounded console/network logs.
 */
export class BrowserSession {
  readonly sessionId: string;
  readonly context: BrowserContext;
  readonly engine: BrowserEngine;
  readonly logs = new BrowserLogs();
  readonly screencast: Screencast;
  /** Page dialogs waiting for a viewer or an agent to answer them. */
  readonly dialogs: DialogKeeper;
  /** What each agent looked at, which is all it may act on. */
  readonly looks = new Looks(this);
  readonly acting = new Acting(this.looks, (tabId) => this.page(tabId));
  readonly reopened: boolean;
  private readonly tabs = new Map<string, TabState>();
  private readonly titles = new Map<string, string>();
  private readonly byPage = new WeakMap<Page, TabState>();
  private readonly input = new InputForwarder();
  private readonly stream: (data: RunnerStream) => void;
  private activeTabId: string | undefined;
  private nextTab = 1;
  private viewport: ViewportMetrics;
  private closed = false;
  /** Native: the relay connection dropped; tabs closing now are not really closing. */
  private disconnected = false;
  /** Native: when the view's size was last measured (it follows the desktop panel). */
  private measuredAt = 0;
  private lastPublished = "";
  readonly timeoutMs: number;
  readonly actionTimeoutMs: number;
  private readonly disconnect: (() => Promise<void>) | undefined;

  constructor(opts: BrowserSessionOptions) {
    this.sessionId = opts.sessionId;
    this.context = opts.context;
    this.viewport = opts.viewport;
    this.stream = opts.stream;
    this.timeoutMs = opts.timeoutMs;
    this.actionTimeoutMs = opts.actionTimeoutMs ?? ACTION_TIMEOUT_MS;
    this.engine = opts.engine ?? "runner";
    this.reopened = opts.reopened ?? false;
    this.disconnect = opts.disconnect;
    this.context.setDefaultTimeout(this.actionTimeoutMs);
    this.context.setDefaultNavigationTimeout(opts.timeoutMs);
    this.screencast = new Screencast(opts.sessionId, (frame: FrameStream) => this.stream(frame));
    this.dialogs = new DialogKeeper({
      timeoutMs: opts.dialogTimeoutMs,
      onChange: (dialogs, closed) => {
        if (this.closed) return;
        const { sessionId } = this;
        this.stream({ kind: "browser.dialogs", sessionId, dialogs, ...(closed ? { closed } : {}) });
      },
    });
    // Without a listener Playwright dismisses every dialog at once: hold them for an answer.
    this.context.on("dialog", (dialog) => this.onDialog(dialog));
    // Native views have whatever size the desktop panel gives them: frames are only capped.
    const frame = this.native ? nativeFrame() : framePixels(this.viewport);
    void this.screencast.setFrameSize(frame, this.viewport);
    // Pages opened by the page itself (popups, target=_blank) become tabs too.
    this.context.on("page", (page) => {
      // Pages can still open while the browser closes, and they close with it.
      if (this.closed) return;
      // The browser's own pages (Edge opens its downloads list) are no tabs of the session.
      if (/^(?:edge|chrome|devtools):/.test(page.url())) void page.close().catch(() => undefined);
      else if (!this.byPage.has(page)) this.register(page, false);
      // The shown tab stays in front: one behind another draws about once a second, and every
      // click waits for its element to be drawn in the same place twice.
      const shown = this.activeTabId ? this.tabs.get(this.activeTabId) : undefined;
      if (!this.native) void shown?.page.bringToFront().catch(() => undefined);
    });
    // A relay announces the views the app already has (the runner reconnected).
    for (const page of this.context.pages()) if (!this.byPage.has(page)) this.register(page, true);
  }

  private get native(): boolean {
    return this.engine === "native";
  }

  get isClosed(): boolean {
    return this.closed;
  }

  /** The viewport every tab is emulated at (CSS pixels and device scale factor). */
  get viewportSize(): ViewportMetrics {
    return { ...this.viewport };
  }

  listTabs(): BrowserTab[] {
    return [...this.tabs.values()].map((state) => ({
      tabId: state.tabId,
      url: urlOf(state),
      title: this.titles.get(state.tabId) ?? "",
      active: state.tabId === this.activeTabId,
      ...state.status,
    }));
  }

  /** Open a new tab (optionally at `url`) and make it active. */
  async openTab(url?: string): Promise<BrowserTab> {
    this.assertOpen();
    // Refused before the tab opens, so a bad address leaves no empty tab behind.
    if (url) normalizeUrl(url);
    const page = await this.context.newPage();
    const state = this.byPage.get(page) ?? this.register(page, true);
    await this.activate(state.tabId);
    if (url) await this.navigate(url, state.tabId);
    return this.tab(state.tabId);
  }

  async closeTab(tabId: string): Promise<void> {
    const state = this.tabState(tabId);
    await state.page.close();
  }

  /** Make a tab the one the panel shows and commands target by default. */
  async activate(tabId: string): Promise<void> {
    const state = this.tabState(tabId);
    if (this.activeTabId !== tabId) {
      this.activeTabId = tabId;
      this.publishTabs();
    }
    await state.page.bringToFront().catch(() => undefined);
    await state.sized;
    await this.screencast.setTab({ tabId, cdp: await this.cdp(state) });
  }

  /** The page of `tabId`, or of the active tab. */
  page(tabId?: string): Page {
    return this.tabState(tabId).page;
  }

  /** Resolve a tab id (default: the active tab). */
  tabId(tabId?: string): string {
    return this.tabState(tabId).tabId;
  }

  async navigate(url: string, tabId?: string): Promise<{ url: string; status: number | null }> {
    const { tabId: id, page } = this.tabState(tabId);
    const target = normalizeUrl(url);
    const response = await this.dialogs
      .whileNavigating(id, () => page.goto(target, { waitUntil: "domcontentloaded" }))
      .catch(async (error: unknown) => {
        // A file to download never becomes a page: the tab stays where it is.
        if (isDownload(error)) return null;
        return failNavigation(page, `open ${target}`, error);
      });
    await this.refreshTitle(page);
    return { url: this.tab(id).url, status: response?.status() ?? null };
  }

  async history(action: "back" | "forward" | "reload", tabId?: string): Promise<string> {
    const { tabId: id, page } = this.tabState(tabId);
    const options = { waitUntil: "domcontentloaded" as const };
    await this.dialogs
      .whileNavigating(id, async () => {
        if (action === "back") await page.goBack(options);
        else if (action === "forward") await page.goForward(options);
        else await page.reload(options);
      })
      .catch((error: unknown) =>
        failNavigation(page, action === "reload" ? "reload the page" : `go ${action}`, error),
      );
    await this.refreshTitle(page);
    return this.tab(id).url;
  }

  /** Stop loading a tab: a navigation waiting for it ends as `navigation_aborted`. */
  async stop(tabId?: string): Promise<string> {
    const state = this.tabState(tabId);
    await (await this.cdp(state)).send("Page.stopLoading");
    return urlOf(state);
  }

  /**
   * Set the viewport of every tab, and of tabs opened later. The request is clamped
   * (`fitViewport`); the screencast follows with frames at the new device pixels.
   * Returns what was applied.
   */
  async setViewport(request: {
    width: number;
    height: number;
    deviceScaleFactor?: number;
  }): Promise<ViewportMetrics> {
    this.assertOpen();
    // A native view is as big as the desktop panel: report that instead of emulating.
    if (this.native) return this.measure();
    const next = fitViewport(request);
    if (sameViewport(next, this.viewport)) return { ...next };
    this.viewport = next;
    await Promise.all(
      [...this.tabs.values()].map((state) => {
        state.sized = this.emulate(state);
        return state.sized;
      }),
    );
    await this.screencast.setFrameSize(framePixels(next), next);
    return { ...next };
  }

  /**
   * Forward panel input to the active tab. Dropped while a dialog pauses the page (it would only
   * pile up behind it); input that opens a dialog returns once it is open.
   */
  async dispatchInput(input: BrowserInput): Promise<void> {
    const state = this.tabState();
    if (this.dialogs.get(state.tabId)) return;
    const cdp = await this.cdp(state);
    if (this.native && "frameWidth" in input) {
      // A native view's frame always shows the whole view, so map against the view's own CSS
      // size. Frame metadata isn't trusted for that: its units follow the platform's scale
      // handling (DIPs rather than CSS pixels on HiDPI macOS).
      const { viewportWidth: _w, viewportHeight: _h, ...pointer } = input;
      const viewport = await this.nativeViewport();
      await this.dialogs.race(state.tabId, () => this.input.dispatch(cdp, pointer, viewport));
      return;
    }
    await this.dialogs.race(state.tabId, () => this.input.dispatch(cdp, input, this.viewport));
  }

  /**
   * Close the session's browser. Native: with `closeTabs` (the browser was closed) the views
   * close too; without it (the runner stops, or the session moves to the runner's Chromium) only
   * the relay connection is dropped and the views stay in the app.
   */
  async close(opts: { closeTabs?: boolean } = {}): Promise<void> {
    if (this.closed) return;
    this.closed = true;
    this.dialogs.dispose();
    await this.screencast.dispose();
    if (this.native) {
      if (opts.closeTabs) {
        await Promise.all([...this.tabs.values()].map((t) => t.page.close().catch(() => {})));
      }
      await this.disconnect?.().catch(() => undefined);
    } else {
      await this.context.close().catch(() => undefined);
    }
    this.tabs.clear();
    this.activeTabId = undefined;
  }

  /**
   * Native: the relay connection dropped (the app quit or crashed). Returns the tabs as they
   * were, for reopening them in the runner's Chromium; the session is closed.
   */
  markDisconnected(): BrowserHandoffTab[] {
    const tabs = this.listTabs().map(({ url, active }) => ({ url, active }));
    this.disconnected = true;
    this.closed = true;
    this.dialogs.dispose();
    void this.screencast.dispose();
    this.tabs.clear();
    this.activeTabId = undefined;
    return tabs;
  }

  private register(page: Page, quiet: boolean): TabState {
    const tabId = `t${this.nextTab++}`;
    const state: TabState = { tabId, page, status: IDLE_TAB, sized: Promise.resolve() };
    this.tabs.set(tabId, state);
    this.byPage.set(page, state);
    this.logs.attach(page, tabId);
    this.looks.watch(page);
    state.sized = this.emulate(state);
    void this.dialogs.watchClosing(tabId, this.cdp(state));
    void watchTabStatus(this.cdp(state), (status) => {
      state.status = status;
      this.publishTabs();
    });
    const retitle = () => void this.refreshTitle(page).catch(() => undefined);
    page.on("framenavigated", (frame) => {
      if (frame === page.mainFrame()) retitle();
    });
    page.on("load", retitle);
    page.on("requestfailed", (request) => {
      if (request.isNavigationRequest() && isMainFrame(request, page)) {
        state.failedUrl = request.url();
      }
    });
    page.on("close", () => {
      // A dropped relay closes every native tab at once: wait a moment to tell that apart
      // from a tab really closing, so the tabs can still be reopened elsewhere.
      const gone = () => void this.onClosed(state).catch(() => undefined);
      if (this.native) setTimeout(gone, NATIVE_CLOSE_SETTLE_MS);
      else gone();
    });
    if (!this.activeTabId) void this.activate(tabId).catch(() => undefined);
    else if (!quiet) this.publishTabs();
    return state;
  }

  private async onClosed(state: TabState): Promise<void> {
    if (this.disconnected) return;
    this.tabs.delete(state.tabId);
    this.titles.delete(state.tabId);
    this.dialogs.closedElsewhere(state.tabId);
    if (this.closed) return;
    if (this.activeTabId === state.tabId) {
      this.activeTabId = undefined;
      const next = [...this.tabs.keys()].at(-1);
      if (next) await this.activate(next).catch(() => undefined);
      else await this.screencast.setTab(undefined);
    }
    this.publishTabs();
  }

  /** A page dialog opened: hold it on its tab (a page not seen yet becomes a tab first). */
  private onDialog(dialog: Dialog): void {
    const page = dialog.page();
    const state =
      page && !this.closed ? (this.byPage.get(page) ?? this.register(page, false)) : null;
    if (state) this.dialogs.opened(state.tabId, dialog);
    else void dialog.dismiss().catch(() => undefined);
  }

  /**
   * A tab's title as its page has it now, which the tab list takes over (a script can change it
   * without a navigation). A page that doesn't answer keeps its last one.
   */
  async readTitle(tabId: string): Promise<string> {
    const { page } = this.tabState(tabId);
    const known = this.titles.get(tabId) ?? "";
    const title = await withTimeout(pageTitle(page, known), TITLE_TIMEOUT_MS).catch(() => known);
    if (title !== known && this.tabs.has(tabId)) {
      this.titles.set(tabId, title);
      this.publishTabs();
    }
    return title;
  }

  private async refreshTitle(page: Page): Promise<void> {
    const state = this.byPage.get(page);
    if (!state || page.isClosed()) return;
    const title = await pageTitle(page, this.titles.get(state.tabId) ?? "").catch(() => "");
    // The tab may have closed while its page answered.
    if (!this.tabs.has(state.tabId)) return;
    this.titles.set(state.tabId, title);
    this.publishTabs();
  }

  /** Emulate the session viewport on a tab (never throws: a closing tab just stays as is). */
  private async emulate(state: TabState): Promise<void> {
    if (this.native) return;
    try {
      const cdp = await this.cdp(state);
      await cdp.send(
        "Emulation.setDeviceMetricsOverride",
        deviceMetricsParams(this.viewport) as never,
      );
    } catch {
      // The tab closed under us.
    }
  }

  /**
   * A view's own size (CSS pixels and scale); undefined while it has none. Throws when the page
   * doesn't answer in time.
   */
  private async viewSize(page: Page): Promise<ViewportMetrics | undefined> {
    // A string: the runner has no DOM types, and the page computes it in its own realm. A page
    // busy in a long script must not stall input or a viewport answer.
    const metrics = (await withTimeout(
      page.evaluate("[window.innerWidth, window.innerHeight, window.devicePixelRatio]"),
      NATIVE_MEASURE_TIMEOUT_MS,
    )) as number[];
    const [width, height, scale] = metrics;
    return width && height ? { width, height, deviceScaleFactor: scale || 1 } : undefined;
  }

  /** The shown native view's size, just measured: the session's viewport follows it. */
  private adopt(next: ViewportMetrics): void {
    const changed = !sameViewport(next, this.viewport);
    this.viewport = next;
    this.measuredAt = Date.now();
    // The screencast's metadata for stills, and its frame size floor, follow the real view.
    if (changed) void this.screencast.setFrameSize(nativeFrame(), next);
  }

  /**
   * The shown native view's actual size, as the desktop panel laid it out. Tolerant, for viewer
   * input and viewport answers: a view that doesn't answer keeps its last size.
   */
  private async measure(): Promise<ViewportMetrics> {
    try {
      const next = await this.viewSize(this.page());
      if (next) this.adopt(next);
      else this.measuredAt = Date.now();
    } catch {
      // No tab yet, or it is navigating: keep the last size.
    }
    return { ...this.viewport };
  }

  /**
   * Native: measure the view now (a viewer starts watching), so the screencast knows its real
   * size. The runner engine owns its size already.
   */
  async syncViewport(): Promise<void> {
    if (this.native) await this.measure();
  }

  /**
   * The viewport of `tabId` (default: the active tab) that an agent's coordinates refer to, now:
   * the emulated size every tab shares, or a native view's own size measured fresh (agent actions
   * are few, and the panel may have just resized). A native view in the background can differ
   * from the shown one, so only the shown view's size updates the session's viewport. Strict,
   * unlike `measure`: a view that can't be measured (busy in a script, navigating) fails with a
   * retryable `viewport_unavailable` instead of borrowing another size, so no action is sent.
   */
  async currentViewport(tabId?: string): Promise<ViewportMetrics> {
    const state = this.tabState(tabId);
    if (!this.native) return { ...this.viewport };
    const size = await this.viewSize(state.page).catch(() => undefined);
    if (!size) {
      throw new CommandError(
        "viewport_unavailable",
        `Could not measure the size of tab ${state.tabId} (the page may be busy or loading), so nothing was done. Try again in a moment.`,
      );
    }
    if (state.tabId === this.activeTabId) this.adopt(size);
    return { ...size };
  }

  /** The native view's size for input, measured at most once a second (pointer moves are many). */
  private async nativeViewport(): Promise<ViewportMetrics> {
    if (Date.now() - this.measuredAt > NATIVE_MEASURE_MS) return this.measure();
    return { ...this.viewport };
  }

  /** Reuse this tab's connection, with a deadline even when the page stops answering. */
  async withPointer(tabId: string, draw: (cdp: CDPSession) => Promise<void>) {
    const state = this.tabState(tabId);
    await withTimeout(this.cdp(state).then(draw), 450);
  }

  private cdp(state: TabState): Promise<CDPSession> {
    state.cdp ??= this.context.newCDPSession(state.page);
    return state.cdp;
  }

  /** A tab as the panel lists it. */
  tab(tabId: string): BrowserTab {
    const tab = this.listTabs().find((t) => t.tabId === tabId);
    if (!tab) throw new CommandError("not_found", `No tab ${tabId}`);
    return tab;
  }

  private tabState(tabId?: string): TabState {
    this.assertOpen();
    const id = tabId ?? this.activeTabId;
    const state = id ? this.tabs.get(id) : undefined;
    if (!state) {
      throw new CommandError(
        "not_found",
        tabId ? `No tab ${tabId}` : "The session has no open tab",
      );
    }
    return state;
  }

  private assertOpen(): void {
    if (this.closed) throw new CommandError("not_found", "The browser session is closed");
  }

  private publishTabs(): void {
    if (this.closed) return;
    const tabs = this.listTabs();
    const key = JSON.stringify(tabs);
    if (key === this.lastPublished) return;
    this.lastPublished = key;
    this.stream({ kind: "browser.tabs", sessionId: this.sessionId, tabs, engine: this.engine });
  }
}
