import { EventEmitter } from "node:events";
import type { BrowserContext, Page } from "playwright-core";
import { describe, expect, it } from "vitest";
import { BrowserSession } from "../src/browser/session";
import { DEFAULT_VIEWPORT } from "../src/browser/viewport";

/** A tab with only what a session touches when it adopts and closes one. */
function fakePage(): Page {
  const page = Object.assign(new EventEmitter(), {
    url: () => "http://localhost/",
    title: async () => "",
    isClosed: () => false,
    mainFrame: () => null,
    bringToFront: async () => undefined,
    close: async () => undefined,
  });
  return page as unknown as Page;
}

/** A browser context whose `close` waits, as the real one does while its pages still run. */
function fakeContext() {
  let closed = () => {};
  const pages: Page[] = [];
  const context = Object.assign(new EventEmitter(), {
    setDefaultTimeout: () => undefined,
    setDefaultNavigationTimeout: () => undefined,
    pages: () => pages,
    newCDPSession: async () =>
      Object.assign(new EventEmitter(), { send: async () => ({ frameTree: { frame: {} } }) }),
    close: () => new Promise<void>((resolve) => (closed = resolve)),
  });
  return { context, pages, finishClosing: () => closed() };
}

describe("a page opening a window while its browser closes", () => {
  // Every session's agents run in the runner's process, and an exception thrown from an event
  // handler ends it.
  it("throws nothing out of the event handler", async () => {
    const { context, pages, finishClosing } = fakeContext();
    pages.push(fakePage());
    const session = new BrowserSession({
      sessionId: "s1",
      context: context as unknown as BrowserContext,
      viewport: DEFAULT_VIEWPORT,
      stream: () => undefined,
      timeoutMs: 1_000,
    });
    expect(session.listTabs()).toHaveLength(1);

    const closing = session.close();
    expect(() => context.emit("page", fakePage())).not.toThrow();
    // Let `close` get as far as closing the context, with its tabs still listed.
    await new Promise((resolve) => setImmediate(resolve));
    expect(() => context.emit("page", fakePage())).not.toThrow();
    finishClosing();
    await closing;
    expect(() => context.emit("page", fakePage())).not.toThrow();
    expect(session.listTabs()).toEqual([]);
  });
});
