import { setTimeout as delay } from "node:timers/promises";
import type { Frame, Page, Request } from "playwright-core";
import type { Doc } from "./documents";

/** "No content" and "reset content": the browser stays on the page it has. */
const STAYS = new Set([204, 205]);
/** Longest wait for a navigation under way before input is sent to the page that is still there. */
const ARRIVE_MS = 1_000;
const ARRIVE_POLL_MS = 10;

/**
 * When tabs and frames leave the document they show (§12.2): what is asked of the browser about a
 * navigation before and after an agent's input. Only the start of one is taken from Playwright's
 * events: its end can be told after input has already reached the next page.
 */
export class Departures {
  /** Each frame's latest navigation: when it was asked for, and whether it has arrived or failed. */
  private readonly leaving = new WeakMap<Frame, { at: number; over: boolean }>();
  private readonly watched = new WeakSet<Page>();

  /** Follow a tab's navigations from its first moment, for `arrived` and `overtook`. */
  watch(page: Page): void {
    if (this.watched.has(page)) return;
    this.watched.add(page);
    const frameOf = (request: Request): Frame | null => {
      try {
        return request.isNavigationRequest() ? request.frame() : null;
      } catch {
        // A new window's first request, before its frame is known.
        return null;
      }
    };
    const over = (frame: Frame | null) => {
      const leaving = frame && this.leaving.get(frame);
      if (leaving) leaving.over = true;
    };
    page.on("request", (request) => {
      const frame = frameOf(request);
      // A redirect carries on with the navigation it is part of.
      if (!frame || request.redirectedFrom()) return;
      this.leaving.set(frame, { at: performance.now(), over: false });
    });
    page.on("response", (response) => {
      if (STAYS.has(response.status())) over(frameOf(response.request()));
    });
    page.on("requestfailed", (request) => over(frameOf(request)));
    page.on("download", () => over(page.mainFrame()));
    page.on("framenavigated", over);
  }

  /**
   * Whether the page that replaced `doc` was on its way before the input was sent, rather than
   * asked for by it. In doubt it was: that only makes an agent look again.
   */
  overtook(page: Page, doc: Doc, started: number): boolean {
    return !framesOf(page, doc.frame).some((f) => (this.leaving.get(f)?.at ?? 0) >= started);
  }

  /** Let a navigation that is under way arrive, so input isn't sent to a page about to go. */
  async arrived(page: Page, frame: Frame): Promise<void> {
    const deadline = performance.now() + ARRIVE_MS;
    const underWay = () => framesOf(page, frame).some((f) => this.leaving.get(f)?.over === false);
    while (!page.isClosed() && underWay() && performance.now() < deadline) {
      await delay(ARRIVE_POLL_MS);
    }
  }
}

/** A frame and those around it: when one of them goes, so does what is in it. */
function framesOf(page: Page, frame: Frame): Frame[] {
  const frames = [page.mainFrame()];
  for (let f: Frame | null = frame; f && f !== page.mainFrame(); f = f.parentFrame())
    frames.push(f);
  return frames;
}
