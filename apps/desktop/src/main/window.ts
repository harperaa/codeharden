import { writeFileSync } from "node:fs";
import { HARDEN_PRODUCT_NAME } from "@codeden/contracts";
import { BrowserWindow, type Rectangle, screen, shell } from "electron";
import { CHANNELS } from "../shared/channels";
import { BOOT_BACKGROUND, bootPage } from "./boot-page";
import { applyContentSecurityPolicy } from "./content-security";
import { hardenWindowTitle } from "./harden-display";
import { allowPermission, externalUrl, isServerUrl, redactToken } from "./security";
import { readWindowState, restoreBounds, type WindowState } from "./window-state";
import { WindowZoom, type ZoomCommand } from "./zoom";

export interface MainWindowOptions {
  preload: string;
  icon: string;
  /** `<home>/desktop/window-state.json`. */
  stateFile: string;
  show: boolean;
  /** Close hides the window instead (keep running in the tray); read on every close. */
  hideOnClose: () => boolean;
  log: (message: string) => void;
  quit: () => void;
  onRendererGone: (details: Electron.RenderProcessGoneDetails, retry: boolean) => void;
}

/**
 * The CodeDen window (§17): the server's own UI, sandboxed and context-isolated, with only the
 * preload bridge. It can't navigate away from the server's origin; links open in the system
 * browser. It remembers its bounds and zoom, and hides to the tray on close when the setting
 * says so.
 */
export class MainWindow {
  readonly window: BrowserWindow;
  private readonly zoomControl: WindowZoom;
  private origin: string | null = null;
  private quitting = false;
  private lastRendererExit = -Infinity;
  /** Was maximised when it was last seen, and is again the first time it shows. */
  private maximizeFirst = false;
  /** The UI's theme, as last read from it (`readTheme`); saved with the window state. */
  private dark: boolean;

  constructor(private readonly opts: MainWindowOptions) {
    const saved = readWindowState(opts.stateFile);
    // The primary display first: the default size is fitted to it.
    const displays = screen.getAllDisplays().map((d) => d.workArea);
    const bounds = restoreBounds(saved, [screen.getPrimaryDisplay().workArea, ...displays]);
    this.dark = saved?.dark ?? true;
    this.window = new BrowserWindow({
      x: bounds.x,
      y: bounds.y,
      width: bounds.width,
      height: bounds.height,
      minWidth: 900,
      minHeight: 600,
      show: false,
      title: hardenWindowTitle(""),
      icon: opts.icon,
      // The UI's own background in its last theme, so nothing flashes before a page paints.
      backgroundColor: this.dark ? BOOT_BACKGROUND.dark : BOOT_BACKGROUND.light,
      autoHideMenuBar: process.platform !== "darwin",
      webPreferences: {
        preload: opts.preload,
        contextIsolation: true,
        sandbox: true,
        nodeIntegration: false,
        webSecurity: true,
        spellcheck: true,
        // Keep the live connection and notifications timely while hidden in the tray. The page
        // then never learns that it is hidden, so `trackShown` tells it.
        backgroundThrottling: false,
      },
    });
    // Maximising a hidden window shows it.
    if (bounds.maximized && opts.show) this.window.maximize();
    else this.maximizeFirst = bounds.maximized;
    this.zoomControl = new WindowZoom(this.window.webContents, saved?.zoomFactor, () =>
      this.saveState(),
    );
    this.window.once("ready-to-show", () => {
      if (opts.show) this.show();
    });
    this.window.webContents.on("render-process-gone", (_event, details) => {
      opts.log(`window: renderer exited (code ${details.exitCode}, reason ${details.reason})`);
      const now = performance.now();
      const retry = now - this.lastRendererExit >= 30_000;
      this.lastRendererExit = now;
      if (!this.quitting) opts.onRendererGone(details, retry);
    });
    // The title bar shows the version line; the page's title only adds its waiting count.
    this.window.on("page-title-updated", (event, title) => {
      event.preventDefault();
      this.window.setTitle(hardenWindowTitle(title));
    });
    this.guard();
    this.trackBounds();
    this.trackTheme();
    this.trackShown();
  }

  /**
   * Show the loading screen (`bootPage`) at once, while the server starts: the window opens
   * as soon as it has painted, instead of staying hidden until the UI loads.
   */
  async showBootPage(): Promise<void> {
    if (this.window.isDestroyed() || this.origin) return;
    try {
      await this.window.loadURL(
        `data:text/html;charset=utf-8,${encodeURIComponent(bootPage(this.dark))}`,
      );
    } catch {
      this.opts.log("window: could not show the loading screen");
    }
  }

  /** Zoom the UI in or out a step, or back to 100% (View menu); saved with the window state. */
  zoom(command: ZoomCommand): void {
    if (!this.window.isDestroyed()) this.zoomControl.apply(command);
  }

  get zoomFactor(): number {
    return this.zoomControl.factor;
  }

  /** Load the server's UI (the launch URL authenticates and is replaced by a redirect). */
  async load(url: string): Promise<void> {
    this.origin = new URL(url).origin;
    try {
      await this.window.loadURL(url);
    } catch (error) {
      // The error quotes the launch URL, which carries the install token.
      throw new Error(redactToken(String(error)));
    }
  }

  async showRecovery(): Promise<void> {
    if (this.quitting || this.window.isDestroyed()) return;
    const menuHint = process.platform === "darwin" ? "" : "Press Alt to show the menu bar. ";
    const page = `<!doctype html><meta charset="utf-8"><title>${HARDEN_PRODUCT_NAME}</title>
      <h1>${HARDEN_PRODUCT_NAME} could not load</h1>
      <p>${menuHint}In the Help menu, choose Retry Loading ${HARDEN_PRODUCT_NAME} or Export Diagnostics.</p>`;
    try {
      await this.window.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(page)}`);
    } catch {
      this.opts.log("window: could not show the recovery page");
      return;
    }
    if (this.opts.show && !this.window.isVisible()) this.show();
  }

  get serverOrigin(): string | null {
    return this.origin;
  }

  /** Whether anyone can see it: not hidden to the tray, not minimised. */
  get isShown(): boolean {
    return !this.window.isDestroyed() && this.window.isVisible() && !this.window.isMinimized();
  }

  show(): void {
    if (this.window.isMinimized()) this.window.restore();
    if (this.maximizeFirst) {
      this.maximizeFirst = false;
      this.window.maximize();
    }
    this.window.show();
    this.window.focus();
  }

  /** Let the next close really close (Quit). */
  allowClose(): void {
    this.quitting = true;
  }

  /** Lock navigation to the server and hand everything else to the OS. */
  private guard(): void {
    const contents = this.window.webContents;
    contents.setWindowOpenHandler(({ url }) => {
      const external = externalUrl(url);
      if (external && !(this.origin && isServerUrl(url, this.origin))) {
        void shell.openExternal(external);
      }
      return { action: "deny" };
    });
    contents.on("will-navigate", (event, url) => {
      if (this.origin && isServerUrl(url, this.origin)) return;
      event.preventDefault();
      const external = externalUrl(url);
      if (external) void shell.openExternal(external);
    });
    contents.on("will-attach-webview", (event) => event.preventDefault());
    const session = contents.session;
    applyContentSecurityPolicy(session, () => this.origin);
    session.setPermissionRequestHandler((wc, permission, callback, details) => {
      const media = "mediaTypes" in details ? (details.mediaTypes ?? []) : [];
      const ok =
        this.origin !== null && allowPermission(permission, wc.getURL(), this.origin, media);
      if (!ok) this.opts.log(`window: denied permission ${permission}`);
      callback(ok);
    });
    session.setPermissionCheckHandler((_wc, permission, requestingOrigin) =>
      this.origin === null
        ? false
        : allowPermission(
            permission,
            requestingOrigin,
            this.origin,
            permission === "media" ? ["audio"] : [],
          ),
    );
  }

  private trackBounds(): void {
    let timer: NodeJS.Timeout | undefined;
    const save = () => {
      clearTimeout(timer);
      timer = setTimeout(() => this.saveState(), 400);
    };
    for (const event of ["resize", "move", "maximize", "unmaximize"] as const) {
      this.window.on(event as "resize", save);
    }
    this.window.on("close", (event) => {
      this.saveState();
      if (this.quitting) return;
      event.preventDefault();
      // Keep running in the tray, or (with that setting off) closing the window quits.
      if (this.opts.hideOnClose()) this.window.hide();
      else this.opts.quit();
    });
  }

  /** Tells the page when it can be seen, so what only draws or plays rests while it can't. */
  private trackShown(): void {
    const tell = () => {
      if (!this.window.isDestroyed())
        this.window.webContents.send(CHANNELS.windowShown, this.isShown);
    };
    for (const event of ["show", "hide", "minimize", "restore"] as const) {
      this.window.on(event as "show", tell);
    }
  }

  /** Keep the saved theme in step with the UI's: read whenever its page loads or loses focus. */
  private trackTheme(): void {
    const read = () => void this.readTheme();
    this.window.webContents.on("did-finish-load", read);
    this.window.on("blur", read);
    this.window.on("hide", read);
  }

  /** Whether the UI shows dark (its `<html>` class), saved when it changed. */
  private async readTheme(): Promise<void> {
    const contents = this.window.webContents;
    if (this.window.isDestroyed() || !this.origin || !contents.getURL().startsWith(this.origin)) {
      return;
    }
    try {
      const dark: unknown = await contents.executeJavaScript(
        'document.documentElement.classList.contains("dark")',
      );
      if (typeof dark !== "boolean" || dark === this.dark) return;
      this.dark = dark;
      this.saveState();
    } catch {
      // The page went away meanwhile: the next load reads it again.
    }
  }

  private saveState(): void {
    if (this.window.isDestroyed() || this.window.isMinimized()) return;
    const b: Rectangle = this.window.isMaximized()
      ? this.window.getNormalBounds()
      : this.window.getBounds();
    const state: WindowState = {
      ...b,
      maximized: this.window.isMaximized() || this.maximizeFirst,
      zoomFactor: this.zoomControl.factor,
      dark: this.dark,
    };
    try {
      writeFileSync(this.opts.stateFile, JSON.stringify(state));
    } catch (error) {
      this.opts.log(`window: could not save its state: ${String(error)}`);
    }
  }
}
