import { randomUUID } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";
import type { ElementHandle, Frame, Locator, Page } from "playwright-core";
import { CommandError } from "../errors";
import type { PageCommands, Receipts, Standing } from "./page-side";
import { askWorld } from "./page-world";

/**
 * The documents a session's browser shows (§12.2). A tab keeps its id and a frame its place while
 * the page in them changes, so what an agent may act on is the document itself: known by an id only
 * it has, and spoken to with commands that do nothing in any other (`page-side.ts`).
 */
export interface Doc {
  readonly id: string;
  readonly frame: Frame;
  readonly url: string;
  /** Its real origin; null when it has none to compare (a sandbox, `data:`): only itself counts. */
  readonly origin: string | null;
  /** Inside another page. */
  readonly embedded: boolean;
}

/**
 * The same page, or a later one of its site (scheme, host and port) in the same tab. An embedded
 * document is only ever itself: any page can embed any site, and swap what it embeds.
 */
export const sameSite = (a: Doc, b: Doc) =>
  a === b || (!a.embedded && !b.embedded && a.origin !== null && a.origin === b.origin);

export interface Point {
  x: number;
  y: number;
}

/** A page that doesn't say this much after so long is stuck in a script, or still starting. */
const ANSWER_MS = 3_000;
/** An embedded frame gets less: a page can hold dozens, and any of them may hang. */
const FRAME_ANSWER_MS = 1_000;
/** One that didn't answer before, such as a PDF viewer, doesn't hold up every action again. */
const SILENT_ANSWER_MS = 150;
/** Input is received within moments; this long for a page that draws slowly. */
const RECEIPT_MS = 250;
const RECEIPT_POLL_MS = 10;

export class PageBusy extends CommandError {
  constructor() {
    super(
      "page_busy",
      "The page doesn't answer (it is loading, or busy in a script), so nothing was sent. Try again in a moment.",
    );
  }
}

/** The document a command was for is no longer there. Nothing was done anywhere. */
export class DocumentGone extends Error {}

/** `promise`, or `page_busy` when the page takes longer than `ms` to answer. */
export async function within<T>(promise: Promise<T>, ms: number): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  promise.catch(() => undefined);
  try {
    return await Promise.race([
      promise,
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new PageBusy()), ms);
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}

type Name = keyof PageCommands;
type Answer<N extends Name> = PageCommands[N]["answer"];

export class Documents {
  private readonly shown = new WeakMap<Frame, Doc>();
  private readonly silent = new WeakSet<Frame>();
  private readonly elements = new WeakMap<Frame, Promise<ElementHandle>>();

  /** The document `frame` shows now. Throws `page_busy` when the page doesn't answer. */
  async current(frame: Frame, answerMs = ANSWER_MS): Promise<Doc> {
    const { id, url, origin } = await this.ask(frame, "who", {}, { ms: answerMs });
    const known = this.shown.get(frame);
    if (known?.id === id) return known;
    const embedded = frame.parentFrame() !== null;
    const doc = { id, frame, url, origin: origin === "null" ? null : origin, embedded };
    this.shown.set(frame, doc);
    return doc;
  }

  /**
   * Every document a page shows, its own first. Embedded ones that don't answer are left out;
   * `patient` gives those that never did the full time again.
   */
  async all(page: Page, patient = false): Promise<Doc[]> {
    const main = page.mainFrame();
    const ask = async (frame: Frame) => {
      const ms = this.silent.has(frame) && !patient ? SILENT_ANSWER_MS : FRAME_ANSWER_MS;
      try {
        const doc = await this.current(frame, ms);
        this.silent.delete(frame);
        return doc;
      } catch {
        this.silent.add(frame);
        return null;
      }
    };
    const embedded = page.frames().filter((frame) => frame !== main);
    const [own, ...others] = await Promise.all([this.current(main), ...embedded.map(ask)]);
    return [own, ...others.filter((doc) => doc !== null)];
  }

  /** Whether a frame still shows `doc`. Once false, it never is again. */
  async isCurrent(doc: Doc): Promise<boolean> {
    return this.in(doc, "standing", {}).then(
      () => true,
      (error: unknown) => {
        if (error instanceof DocumentGone) return false;
        throw error;
      },
    );
  }

  /** Do `command` inside `doc`, or nowhere: throws `DocumentGone` when it was replaced. */
  async in<N extends Name>(
    doc: Doc,
    command: N,
    args: PageCommands[N]["args"],
    on?: ElementHandle,
  ): Promise<Answer<N>> {
    if (doc.frame.isDetached()) throw new DocumentGone();
    return this.ask(doc.frame, command, args, {
      doc: doc.id,
      on,
      ms: doc.embedded ? FRAME_ANSWER_MS : ANSWER_MS,
    });
  }

  /** The document an element is in, from the element itself. Null when it is gone. */
  async ofElement(on: Locator, docs: readonly Doc[], ms: number): Promise<Doc | null> {
    const found = await this.ask(docs[0]?.frame as Frame, "who", {}, { on, ms }).catch(() => null);
    return docs.find((doc) => doc.id === found?.id) ?? null;
  }

  /**
   * Whether an embedded document is there to be seen: its frame, and those around it, neither
   * hidden nor see-through. `among`: every document of the page.
   */
  async isPlain(doc: Doc, among: readonly Doc[]): Promise<boolean> {
    if (!doc.embedded) return true;
    const outer = among.find((other) => other.frame === doc.frame.parentFrame());
    if (!outer) return false;
    try {
      const plain = await this.in(outer, "plain", {}, await this.elementOf(doc.frame));
      return plain && (await this.isPlain(outer, among));
    } catch {
      return false;
    }
  }

  /** The document that has the keyboard, found from the page inwards; null when none says so. */
  async withKeyboard(page: Page): Promise<Doc | null> {
    const main = await this.current(page.mainFrame());
    let { focused, inFrame } = await this.in(main, "standing", {});
    let doc = main;
    while (focused) {
      const inside = page.frames().filter((frame) => frame.parentFrame() === doc.frame);
      const active = await Promise.all(inside.map((frame) => this.isActive(doc, frame)));
      const next = inside[active.indexOf(true)];
      if (!next) return inFrame ? null : doc;
      const there = await this.current(next, FRAME_ANSWER_MS).catch(() => null);
      if (!there) return null;
      doc = there;
      ({ inFrame } = await this.in(doc, "standing", {}));
    }
    return null;
  }

  /** Whether `doc`, which stands like this, still has the keyboard. */
  async hasKeyboard(doc: Doc, standing: Standing): Promise<boolean> {
    if (standing.inFrame) return false;
    let { focused } = standing;
    for (const [frame, outer] of this.around(doc)) {
      if (!(await this.isActive(outer, frame))) return false;
      ({ focused } = await this.in(outer, "standing", {}));
    }
    return focused;
  }

  /** A point in `doc` as the page counts it; null when it can't be told. */
  async outward(doc: Doc, point: Point): Promise<Point | null> {
    let at: Point | null = point;
    for (const [frame, outer] of this.around(doc)) {
      if (at) at = await this.in(outer, "outOf", at, await this.elementOf(frame));
    }
    return at;
  }

  /**
   * What is over an element at a point of the page, or over a frame it is in; null when nothing
   * is, as far as it can be told. Nothing is sent to the page to find out.
   */
  async over(doc: Doc, node: string, point: Point): Promise<string | null> {
    let at = point;
    for (const [frame, outer] of this.around(doc).toReversed()) {
      const inside = await this.in(outer, "into", at, await this.elementOf(frame));
      if (!inside) return null;
      if ("over" in inside) return inside.over;
      at = inside;
    }
    return this.in(doc, "over", { node, x: at.x, y: at.y });
  }

  /** The frames `doc` is in, each with the document around it, from the inside out. */
  private around(doc: Doc): [Frame, Doc][] {
    const all: [Frame, Doc][] = [];
    for (let frame = doc.frame; ; ) {
      const parent = frame.parentFrame();
      if (!parent) return all;
      const outer = this.shown.get(parent);
      if (!outer) throw new DocumentGone();
      all.push([frame, outer]);
      frame = parent;
    }
  }

  /** The document at a point of the page now. Nothing is sent to the page to find out. */
  async at(page: Page, point: Point): Promise<Doc | null> {
    let doc = await this.current(page.mainFrame());
    let at = point;
    for (;;) {
      const inside = page.frames().filter((frame) => frame.parentFrame() === doc.frame);
      const found = await Promise.all(
        inside.map(async (frame) => {
          const there = await this.elementOf(frame)
            .then((element) => this.in(doc, "into", at, element))
            .catch(() => ({ over: "" }));
          return there && "over" in there ? null : { frame, there };
        }),
      );
      const next = found.find((frame) => frame?.there) ?? found.find((frame) => frame);
      if (!next) return doc;
      const embedded = await this.current(next.frame, FRAME_ANSWER_MS).catch(() => null);
      if (!embedded || !next.there) return embedded;
      doc = embedded;
      at = next.there;
    }
  }

  private isActive(outer: Doc, frame: Frame): Promise<boolean> {
    return this.elementOf(frame)
      .then((element) => this.in(outer, "active", {}, element))
      .catch(() => false);
  }

  /** The element a frame is in the page around it. The frame doesn't outlive it. */
  private elementOf(frame: Frame): Promise<ElementHandle> {
    const known = this.elements.get(frame) ?? frame.frameElement();
    this.elements.set(frame, known);
    known.catch(() => this.elements.delete(frame));
    return known;
  }

  /**
   * Whether `doc` received an input event after `before`: its own word for it, which is the only
   * proof that the event didn't go to something that took its place on the screen.
   */
  async received(doc: Doc, kind: keyof Receipts, before: Standing): Promise<Standing | null> {
    const deadline = performance.now() + RECEIPT_MS;
    for (;;) {
      const now = await this.in(doc, "standing", {});
      if (now[kind] > before[kind]) return now;
      if (performance.now() >= deadline) return null;
      await delay(RECEIPT_POLL_MS);
    }
  }

  private async ask<N extends Name>(
    frame: Frame,
    command: N,
    args: PageCommands[N]["args"],
    { doc, on, ms }: { doc?: string; on?: Locator | ElementHandle; ms: number },
  ): Promise<Answer<N>> {
    const message = { doc, nonce: randomUUID(), command, args };
    let answer: { ok?: Answer<N>; gone?: true; error?: string };
    try {
      answer = (await within(askWorld(frame, message, { on, timeout: ms }), ms)) as typeof answer;
      // The element isn't there any more.
      if (!answer) throw new DocumentGone();
    } catch (error) {
      if (frame.isDetached() || frame.page().isClosed()) throw new DocumentGone();
      // An element that isn't there any more is no answer, or waited for until the time is up.
      if (on) throw new DocumentGone();
      if (error instanceof Error && error.name === "TimeoutError") throw new PageBusy();
      throw error;
    }
    if (answer.gone) throw new DocumentGone();
    if (answer.error !== undefined) throw new Error(answer.error);
    return answer.ok as Answer<N>;
  }
}
