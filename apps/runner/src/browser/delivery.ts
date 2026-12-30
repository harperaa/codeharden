import { setTimeout as delay } from "node:timers/promises";
import type { Page } from "playwright-core";
import type { Departures } from "./departures";
import { type Doc, DocumentGone, type Documents } from "./documents";
import type { Receipts, Standing } from "./page-side";

/**
 * Real pointer and key input with a receipt (§12.2). The browser hands an event to whatever is at
 * the point, or has the focus, when it arrives, and a page can change that between any two
 * messages. So the document it was meant for is asked whether it got it, step by step: a click is
 * only finished (the button let go where it was pressed) once the press has arrived there.
 */

export type MouseButton = "left" | "middle" | "right";

/** The input went somewhere else than the document it was for. */
export class Misdelivered extends Error {}

/** The press was in the right document, but beside the element it was for. */
export class Missed extends Error {}

const DRAW_POLL_MS = 10;
/** The pointer's move is received with the next frame the page draws. */
const MOVE_MS = 400;

export class Delivery {
  constructor(
    private readonly documents: Documents,
    private readonly departures: Departures,
  ) {}

  /**
   * Move the pointer to a point and find which of `docs` is there; null when none of them is. When
   * nothing on the page says so, one hides its events, and the first is as good as any: a press
   * asks again.
   */
  async moveTo(page: Page, docs: readonly Doc[], x: number, y: number): Promise<Doc | null> {
    const before = await this.everyone(page, docs);
    await page.mouse.move(x, y);
    const deadline = performance.now() + MOVE_MS;
    for (;;) {
      const now = await this.standings(docs);
      const there = docs.find((doc) => got("move", now.get(doc), before.get(doc)));
      if (there) return there;
      if (performance.now() >= deadline) break;
      await delay(DRAW_POLL_MS);
    }
    return (await this.elsewhere(page, "move", before, docs)) ? null : (docs[0] ?? null);
  }

  /**
   * Press the button where the pointer is, in `doc`. When the press went elsewhere, or beside
   * `node`, the button is let go outside the page, so nothing is clicked, and this throws. False:
   * the press arrived and made the page leave or close, so there is nothing left to finish.
   */
  async press(
    page: Page,
    doc: Doc,
    { button = "left", count = 1, node }: { button?: MouseButton; count?: number; node?: string },
  ): Promise<boolean> {
    const everyone = await this.everyone(page, [doc]);
    const before = await this.documents.in(doc, "aim", { node });
    const sent = performance.now();
    await page.mouse.down({ button, clickCount: count });
    const received = await this.documents.received(doc, "down", before).catch(() => null);
    if (received) return true;
    const now = await this.documents.in(doc, "aim", {}).catch(() => null);
    const missed = got("missed", now ?? undefined, before);
    if (now && !missed && !(await this.elsewhere(page, "down", everyone, [doc]))) return true;
    await this.letGoOutside(page, button);
    // Not a failure: an agent that is told so would do it twice.
    if (page.isClosed() || (!now && !this.departures.overtook(page, doc, sent))) return false;
    throw missed ? new Missed() : new Misdelivered();
  }

  /** Let go of the button, only while `doc` is still what it was pressed in. */
  async release(page: Page, doc: Doc, button: MouseButton = "left"): Promise<void> {
    if (!(await this.documents.isCurrent(doc).catch(() => false))) {
      await this.letGoOutside(page, button);
      throw new Misdelivered();
    }
    await page.mouse.up({ button });
  }

  async click(
    page: Page,
    doc: Doc,
    { button, clicks = 1, node }: { button?: MouseButton; clicks?: number; node?: string } = {},
  ): Promise<void> {
    for (let count = 1; count <= clicks; count++) {
      // The first click may have changed the element, and the second is still part of the same.
      const aim = count === 1 ? node : undefined;
      if (!(await this.press(page, doc, { button, count, node: aim }))) return;
      // A press that arrived is what makes a click: what takes the page's place now only sees the
      // button come up. So this doesn't wait for another answer first.
      await page.mouse.up({ button, clickCount: count });
    }
  }

  /**
   * Send one key to `doc`, which has the keyboard. Returns how it stands afterwards, or null when
   * the key took it away (an Enter that submits). `before`: how everything on the page stood.
   */
  async key(
    page: Page,
    doc: Doc,
    before: ReadonlyMap<Doc, Standing>,
    send: () => Promise<void>,
  ): Promise<Standing | null> {
    const own = before.get(doc);
    if (!own) throw new DocumentGone();
    await send();
    try {
      const received = await this.documents.received(doc, "key", own);
      if (received) return received;
    } catch (error) {
      if (error instanceof DocumentGone) return null;
      throw error;
    }
    const now = await this.documents.in(doc, "standing", {}).catch(() => null);
    const stays = now && (await this.documents.hasKeyboard(doc, now).catch(() => false));
    if (!stays || (await this.elsewhere(page, "key", before, [doc]))) throw new Misdelivered();
    return now;
  }

  /** How everything on the page stands: `docs`, and what is embedded. */
  async everyone(page: Page, docs: readonly Doc[]): Promise<Map<Doc, Standing>> {
    const all = page.frames().length > 1 ? await this.documents.all(page) : [];
    return this.standings([...new Set([...docs, ...all])]);
  }

  /**
   * Whether an event went to something else than `docs`, which gave no receipt for it. A page can
   * hide its events from everything after its own script. Then nobody has it; anywhere else it is
   * found, or the document wasn't there before, or doesn't say.
   */
  private async elsewhere(
    page: Page,
    kind: keyof Receipts,
    before: ReadonlyMap<Doc, Standing>,
    docs: readonly Doc[],
  ): Promise<boolean> {
    if (page.isClosed()) return true;
    const all = await this.documents.all(page).catch(() => null);
    if (!all || all.length < page.frames().length) return true;
    const now = await this.standings(all);
    return all.some((doc) => {
      if (docs.includes(doc)) return false;
      const [then, since] = [before.get(doc), now.get(doc)];
      return !then || !since || got(kind, since, then);
    });
  }

  /** How each document stands; those that are gone or don't answer are left out. */
  private async standings(docs: readonly Doc[]): Promise<Map<Doc, Standing>> {
    const all = await Promise.all(
      docs.map((doc) => this.documents.in(doc, "standing", {}).catch(() => null)),
    );
    const found = new Map<Doc, Standing>();
    for (const [i, standing] of all.entries()) if (standing) found.set(docs[i] as Doc, standing);
    return found;
  }

  private async letGoOutside(page: Page, button: MouseButton): Promise<void> {
    await page.mouse.move(-1, -1).catch(() => undefined);
    await page.mouse.up({ button }).catch(() => undefined);
  }
}

const got = (kind: keyof Receipts, now: Standing | undefined, before: Standing | undefined) =>
  now !== undefined && now[kind] > (before?.[kind] ?? 0);
