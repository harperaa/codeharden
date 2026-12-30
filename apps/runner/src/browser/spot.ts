import { setTimeout as delay } from "node:timers/promises";
import type { ElementHandle } from "playwright-core";
import { errors } from "playwright-core";
import type { Aimed } from "./acting";
import type { Documents, Point } from "./documents";

/**
 * Where an element can be clicked, found **without the page hearing of it** (§12.2). A page acts
 * on the first press it gets, also in a listener that comes before every other, so nothing may be
 * rehearsed with real input (which Playwright's own trial run does): an order would be placed
 * twice. The elements and the documents around them are asked instead.
 */

/** How long to wait before looking again, as an element that can't be clicked yet gets ready. */
const WAITS_MS = [0, 20, 100, 100, 500];
/** First as little as needed, then away from a sticky header or footer that covers it. */
const SCROLLS = [undefined, "end", "center", "start"] as const;

/**
 * Wait until an element can be seen, keeps still, is enabled (unless it is only pointed at) and
 * nothing is over it, and scroll it into view. Returns the point to click, in the page. Throws a
 * timeout that names what was in the way (`failure.ts`).
 */
export async function findSpot(
  documents: Documents,
  aimed: Pick<Aimed, "el" | "node" | "aim">,
  { timeoutMs, enabled = true }: { timeoutMs: number; enabled?: boolean },
): Promise<Point> {
  const deadline = performance.now() + timeoutMs;
  let why = "";
  for (let attempt = 0; ; attempt++) {
    const spot = await look(documents, aimed, enabled, deadline, SCROLLS[attempt % SCROLLS.length]);
    if (typeof spot !== "string") return spot;
    // A last look that the time limit cut short says nothing new.
    if (!why || performance.now() < deadline) why = spot;
    const wait = WAITS_MS[Math.min(attempt, WAITS_MS.length - 1)] as number;
    if (performance.now() + wait >= deadline) {
      throw new errors.TimeoutError(`Timeout ${timeoutMs}ms exceeded.\n  - ${why}`);
    }
    await delay(wait);
  }
}

/** The point, or why there is none now. */
async function look(
  documents: Documents,
  { el, node, aim: { doc } }: Pick<Aimed, "el" | "node" | "aim">,
  enabled: boolean,
  deadline: number,
  scroll: (typeof SCROLLS)[number],
): Promise<Point | string> {
  const timeout = Math.max(1, deadline - performance.now());
  if (!(await el.isVisible())) {
    // One that was taken out isn't visible either, but it won't come back: this throws.
    await documents.in(doc, "middle", { node });
    return "element is not visible";
  }
  try {
    await el.waitForElementState("stable", { timeout });
  } catch (error) {
    if (!(error instanceof errors.TimeoutError)) throw error;
    return "element is not stable";
  }
  if (enabled && !(await el.isEnabled())) return "element is not enabled";
  if (scroll) await documents.in(doc, "scroll", { node, to: scroll });
  else await el.scrollIntoViewIfNeeded({ timeout });
  const middle = await documents.in(doc, "middle", { node });
  if (!middle) return "element is outside of the viewport";
  const point = (await documents.outward(doc, middle)) ?? (await middleOf(el));
  return (await documents.over(doc, node, point)) ?? point;
}

/** In a frame that is turned only the browser knows where things are. */
async function middleOf(el: ElementHandle): Promise<Point> {
  const box = await el.boundingBox();
  if (!box) throw new Error("the page took it away");
  return { x: box.x + box.width / 2, y: box.y + box.height / 2 };
}
