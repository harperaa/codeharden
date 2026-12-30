import { EventEmitter } from "node:events";
import type { Page } from "playwright-core";
import type { Standing } from "../src/browser/page-side";

/**
 * A browser tab for tests of what agents may act on: documents in frames, which answer the
 * runner's commands (`src/browser/page-side.ts`) and get the pointer and the keys as a browser
 * hands them out, to what is at the point or has the focus **when they arrive**.
 */

let ids = 0;

export class FakeDocument {
  readonly id = `doc-${++ids}`;
  readonly seen = { move: 0, down: 0, missed: 0, key: 0, wheel: 0 };
  /** What reached its page: `click`, keys, text put into its fields. */
  readonly got: string[] = [];
  constructor(
    readonly url: string,
    readonly origin = new URL(url).origin,
  ) {}
}

export class FakeFrame {
  constructor(
    readonly tab: FakeTab,
    public document: FakeDocument,
    readonly parent: FakeFrame | null = null,
  ) {}
  url = () => this.document.url;
  isDetached = () => this.tab.closed;
  parentFrame = () => this.parent;
  page = () => this.tab;
  /** The frame's element in the page around it. */
  frameElement = async () => ({
    $: async (selector: string) => (this.parent as FakeFrame).locator(selector, this),
  });
  /** `of`: the frame whose element the command is asked of. */
  locator = (selector: string, of?: FakeFrame) => ({
    textContent: async () => JSON.stringify(this.answer(selector, of)),
  });

  private answer(selector: string, of?: FakeFrame) {
    const body = Buffer.from(selector.slice(selector.indexOf("=") + 1), "base64").toString();
    const { doc: asked, command, args } = JSON.parse(body).message;
    const doc = this.document;
    if (command === "who") return { ok: { id: doc.id, url: doc.url, origin: doc.origin } };
    if (asked !== doc.id) return { gone: true };
    const { focus } = this.tab;
    // Only the page itself can tell, as in a window in the background.
    const focused = this.parent === null;
    const standing: Standing = { ...doc.seen, focused, inFrame: focused && focus !== this };
    if (command === "standing" || command === "aim") return { ok: standing };
    if (command === "active") return { ok: of === focus };
    if (command === "middle") return { ok: { x: 10, y: 10 } };
    if (command === "outOf" || command === "into") return { ok: { x: args.x, y: args.y } };
    if (command === "over") return { ok: null };
    if (command === "kind") return { ok: "editor" };
    if (command === "insert") doc.got.push(args.text);
    return { ok: true };
  }
}

export class FakeTab extends EventEmitter {
  closed = false;
  readonly main = new FakeFrame(this, new FakeDocument("about:blank", "null"));
  readonly embedded: FakeFrame[] = [];
  /** What has the keyboard, and what is under the pointer. */
  focus = this.main;
  under = this.main;
  /** Runs right before each input arrives: a page that acts at the worst moment. */
  before: (input: "move" | "down" | "up" | "key") => void = () => undefined;
  /** The next press is beside the element it is for. */
  missing = false;
  /** Every input that was sent, in order. */
  readonly sent: string[] = [];
  private pressed: FakeDocument | null = null;

  readonly page = this as unknown as Page;
  mainFrame = () => this.main;
  frames = () => [this.main, ...this.embedded];
  isClosed = () => this.closed;
  context = () => this;
  /** Playwright's names of elements: `e2` in the page itself, `f1e2` in its first frame. */
  getByRef(ref: string) {
    const frame = /^f(\d+)/.exec(ref)?.[1];
    return frame ? (this.embedded[Number(frame) - 1] as FakeFrame) : this.main;
  }

  readonly mouse = {
    move: async (x: number) => {
      this.sent.push("move");
      this.before("move");
      if (x >= 0) this.under.document.seen.move++;
      else this.pressed = null;
    },
    down: async () => {
      this.sent.push("down");
      this.before("down");
      this.pressed = this.under.document;
      if (this.missing) this.pressed.seen.missed++;
      else this.pressed.seen.down++;
    },
    up: async () => {
      this.sent.push("up");
      this.before("up");
      if (this.pressed === this.under.document) this.pressed.got.push("click");
      this.pressed = null;
    },
  };

  key = async (key: string) => {
    this.before("key");
    this.focus.document.seen.key++;
    this.focus.document.got.push(key);
  };

  embed(url: string): FakeFrame {
    const frame = new FakeFrame(this, new FakeDocument(url), this.main);
    this.embedded.push(frame);
    return frame;
  }

  /** Another document takes the place of the one in `frame`; `asked`: the navigation began now. */
  goTo(url: string, { asked = true, frame = this.main } = {}): void {
    if (asked) {
      const request = { isNavigationRequest: () => true, redirectedFrom: () => null };
      this.emit("request", { ...request, frame: () => frame });
    }
    frame.document = new FakeDocument(url);
    this.emit("framenavigated", frame);
  }
}
