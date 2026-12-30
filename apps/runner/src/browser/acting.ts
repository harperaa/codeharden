import type { ElementHandle, JSHandle, Page } from "playwright-core";
import { CommandError } from "../errors";
import { Delivery, Misdelivered, Missed, type MouseButton } from "./delivery";
import { type Doc, DocumentGone, type Point } from "./documents";
import type { By, Looks } from "./looks";
import type { Standing } from "./page-side";
import { type Aim, DOING, elsewhere, siteOf } from "./refusals";

/**
 * What agents do in the browser, kept to what they know of it (`looks.ts`, §12.2). All their input
 * goes through here. Text by ref, Enter for it and scripts act inside the known document
 * (`page-side.ts`), or nowhere. Real pointer and key events are sent step by step, each with a
 * receipt from the document it was for (`delivery.ts`); one that went elsewhere is an error.
 */

export type ElementAim = Extract<Aim, { at: "element" }>;

/** An element an agent acts on by ref, bound to its document. */
export interface Aimed {
  tabId: string;
  page: Page;
  el: ElementHandle;
  /** What the element is called inside its document (`page-side.ts`). */
  node: string;
  aim: ElementAim;
}

/** Where input went that its document didn't get, as far as anyone can tell. */
const MISSED: Record<Aim["at"], string> = {
  keys: "a key went to another part of the page.",
  point: "something else got the press, and the click was not finished.",
  script: "it may not have run.",
  element: "something else got the press, and the click was not finished.",
};

function stoppedAt(error: unknown, i: number, keys: readonly unknown[]): unknown {
  if (i === 0 || !(error instanceof CommandError)) return error;
  const typed = `Stopped after ${i} of ${keys.length} characters.`;
  return new CommandError(error.code, `${typed} ${error.message}`);
}

export class Acting {
  private readonly delivery: Delivery;

  constructor(
    private readonly looks: Looks,
    private readonly page: (tabId: string) => Page,
  ) {
    this.delivery = new Delivery(looks.documents, looks.departures);
  }

  /**
   * Act on an element inside its own document. `act` can't reach another: it is bound to the
   * element, or done with commands for the document.
   */
  async onElement<T>(by: By, tabId: string, aim: ElementAim, act: () => Promise<T>): Promise<T> {
    const page = this.page(tabId);
    await this.looks.departures.arrived(page, aim.doc.frame);
    if (!(await this.looks.documents.isCurrent(aim.doc)))
      throw await this.looks.changed(aim, tabId, aim.doc);
    this.looks.workedIn(by, tabId, aim.doc);
    return this.honestly(page, tabId, aim, aim.doc, act);
  }

  /** Move the pointer to `at`, where an element was just found (`findSpot`). */
  async hoverAt({ tabId, aim }: Aimed, at: Point): Promise<void> {
    if (!(await this.delivery.moveTo(this.page(tabId), [aim.doc], at.x, at.y))) {
      throw elsewhere(aim, tabId, `Something else moved over ${aim.ref}.`);
    }
  }

  /**
   * Click an element at `at`, where it was just found. False, with nothing pressed, when the page
   * answered the pointer by moving something. After a press nothing is tried again: the page may
   * have acted on it.
   */
  async clickAt(aimed: Aimed, at: Point, button?: MouseButton, clicks = 1): Promise<boolean> {
    const { tabId, aim, node } = aimed;
    await this.hoverAt(aimed, at);
    if (await this.looks.documents.over(aim.doc, node, at)) return false;
    try {
      await this.delivery.click(this.page(tabId), aim.doc, { button, clicks, node });
    } catch (error) {
      if (!(error instanceof Missed)) throw error;
      throw new Error("the page moved it just as it was pressed, so the click was not finished");
    }
    return true;
  }

  /** Whether anything else than `doc`'s own site is on the page, and could take the focus. */
  async hasStrangers(tabId: string, doc: Doc): Promise<boolean> {
    const page = this.page(tabId);
    if (page.frames().length === 1) return false;
    const docs = await this.looks.documents.all(page);
    // One that didn't answer is unknown, so it counts.
    return (
      docs.length < page.frames().length ||
      docs.some((other) => other.origin === null || other.origin !== doc.origin)
    );
  }

  /** Run a script in a tab's own page: in the document that was checked, or not at all. */
  async script<T>(by: By, tabId: string, run: (doc: JSHandle) => Promise<T>): Promise<T> {
    const aim: Aim = { at: "script" };
    const page = this.page(tabId);
    const { main } = await this.looks.known(by, tabId, aim);
    const handle = await page.mainFrame().evaluateHandle("document");
    // The page that was there before and after the handle was made is the one it is of.
    if (!(await this.looks.documents.isCurrent(main)))
      throw await this.looks.changed(aim, tabId, main);
    return this.honestly(page, tabId, aim, main, () => run(handle));
  }

  /**
   * Point at a place in a tab, in a document the agent knows. `act` gets what it needs to press
   * and let go there (or at `end`); without one the pointer only moves. Returns the document, for
   * the agent to hear when it was one embedded in the page.
   */
  async point(
    by: By,
    tabId: string,
    { x, y }: Point,
    act?: (doc: Doc, delivery: Delivery) => Promise<void>,
    end?: Point,
  ): Promise<Doc> {
    const aim: Aim = { at: "point", x, y };
    const page = this.page(tabId);
    const { docs } = await this.looks.known(by, tabId, aim);
    const known = async (doc: Doc | null) => {
      if (!doc || !docs.includes(doc)) {
        throw elsewhere(aim, tabId, "What is at that point isn't in the page you last looked at.");
      }
      if (!(await this.looks.documents.isPlain(doc, docs))) {
        const site = siteOf(doc.url);
        throw elsewhere(aim, tabId, `A frame of ${site} you can't see lies over that point.`);
      }
      return doc;
    };
    // Where a drag ends gets what is dropped there, so it is looked at first.
    if (end) await known(await this.looks.documents.at(page, end));
    const doc = await known(await this.delivery.moveTo(page, docs, x, y));
    if (!act) return doc;
    this.looks.workedIn(by, tabId, doc);
    await this.honestly(page, tabId, aim, doc, () => act(doc, this.delivery));
    return doc;
  }

  /**
   * Send keys one by one to the document they are for. Stops at the first that it didn't get, or
   * that would go to a page the agent doesn't know, and says how much was typed by then.
   */
  async keys(by: By, tabId: string, keys: readonly (() => Promise<void>)[]): Promise<void> {
    const aim: Aim = { at: "keys" };
    const page = this.page(tabId);
    let doc: Doc | undefined;
    let everyone = new Map<Doc, Standing>();
    for (const [i, key] of keys.entries()) {
      try {
        if (doc) await this.looks.departures.arrived(page, doc.frame);
        // Asked after that wait, right before the key: an answer from before it says nothing.
        let standing = doc && (await this.standing(doc));
        if (!doc || !standing) {
          doc = await this.keyboard(by, tabId, aim);
          everyone = await this.delivery.everyone(page, [doc]);
          standing = await this.standing(doc);
        }
        if (!standing || !(await this.looks.documents.hasKeyboard(doc, standing))) {
          throw this.focusMoved(aim, tabId);
        }
        everyone.set(doc, standing);
        await this.key(page, tabId, aim, doc, () =>
          this.delivery.key(page, doc as Doc, everyone, key),
        );
      } catch (error) {
        throw stoppedAt(error, i, keys);
      }
    }
  }

  /** Send one key, `honestly`: with a receipt it arrived, so there is nothing more to ask. */
  private async key(
    page: Page,
    tabId: string,
    aim: Aim,
    doc: Doc,
    send: () => Promise<Standing | null>,
  ): Promise<void> {
    let received: Standing | null = null;
    const once = async () => {
      received = await send();
    };
    await this.honestly(page, tabId, aim, doc, once, () => received !== null);
  }

  private standing(doc: Doc): Promise<Standing | null> {
    return this.looks.documents.in(doc, "standing", {}).catch((error: unknown) => {
      if (error instanceof DocumentGone) return null;
      throw error;
    });
  }

  /** The document an agent's keys are for, which must have the keyboard. */
  private async keyboard(by: By, tabId: string, aim: Aim): Promise<Doc> {
    const { look, main } = await this.looks.known(by, tabId, aim);
    const doc = look.keys.embedded ? look.keys : main;
    if (doc.embedded && (main !== look.main || !(await this.looks.documents.isCurrent(doc)))) {
      throw await this.looks.changed(aim, tabId, doc);
    }
    if ((await this.looks.documents.withKeyboard(this.page(tabId))) !== doc) {
      throw this.focusMoved(aim, tabId);
    }
    return doc;
  }

  private focusMoved(aim: Aim, tabId: string): CommandError {
    return elsewhere(
      aim,
      tabId,
      "The keyboard moved to another part of the page than you last worked in (type into a field by its ref when it keeps doing that).",
    );
  }

  /**
   * Do something for `doc`, and never report as done what may have gone elsewhere: when another
   * page took its place that was on its way before, or it didn't get what was sent, say so.
   */
  private async honestly<T>(
    page: Page,
    tabId: string,
    aim: Aim,
    doc: Doc,
    act: () => Promise<T>,
    received = () => false,
  ): Promise<T> {
    const started = performance.now();
    const stayed = () => this.looks.documents.isCurrent(doc).catch(() => true);
    let result: T;
    try {
      result = await act();
    } catch (error) {
      if (error instanceof CommandError) throw error;
      if (page.isClosed() || (await stayed())) {
        if (!(error instanceof Misdelivered)) throw error;
        const [done] = DOING[aim.at];
        throw elsewhere(
          aim,
          tabId,
          `The page changed just as this was ${done}: ${MISSED[aim.at]}`,
          true,
        );
      }
      throw await this.looks.changed(aim, tabId, doc, "cut off");
    }
    if (received() || page.isClosed()) return result;
    if (!(await stayed()) && this.looks.departures.overtook(page, doc, started)) {
      throw await this.looks.changed(aim, tabId, doc, "overtaken");
    }
    return result;
  }
}
