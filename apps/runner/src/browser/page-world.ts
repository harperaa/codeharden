import type { BrowserContext, ElementHandle, Frame, Locator } from "playwright-core";
import { selectors } from "playwright-core";
import { PAGE_SIDE } from "./page-side";

/**
 * The way into the browser's isolated world for `page-side.ts`: a Playwright selector engine,
 * which is public API and works for every frame, also in other processes and over the desktop
 * app's relay.
 *
 * Playwright hands a new engine to the browser contexts that are open, and to the ones it creates
 * later. A context of a browser it connects to is neither: it only gets engines registered after
 * it is there. So **every context gets an engine of its own**, under a new name, whichever way it
 * came about. Engines can't be taken back, so each is only a small loader, and `PAGE_SIDE` comes
 * with the first command for a document.
 */

const LOADER = `(() => {
  const queryAll = (root, body) => {
    const bytes = Uint8Array.from(atob(body), (c) => c.charCodeAt(0));
    const { code, message } = JSON.parse(new TextDecoder().decode(bytes));
    if (code) globalThis.codedenPageSide ??= (0, eval)(code);
    const answer = globalThis.codedenPageSide;
    const carrier = document.createElement("i");
    carrier.textContent = JSON.stringify(answer ? answer(message, root) : { load: true });
    return [carrier];
  };
  return { queryAll, query: (root, body) => queryAll(root, body)[0] };
})()`;

const ATTEMPTS = 5;
let count = 0;
const engines = new WeakMap<BrowserContext, Promise<string>>();

/**
 * Give a context its engine. Before anything else is done in it: a document that Playwright has
 * worked in keeps the engines it had then.
 */
export function openWorld(context: BrowserContext): Promise<string> {
  let engine = engines.get(context);
  if (!engine) {
    engine = register();
    engines.set(context, engine);
    engine.catch(() => engines.delete(context));
  }
  return engine;
}

async function register(): Promise<string> {
  for (let attempt = 1; ; attempt++) {
    const name = `codeden${++count}`;
    try {
      await selectors.register(name, { content: LOADER }, { contentScript: true });
      return name;
    } catch (error) {
      // Another session's context closed just then, and Playwright stops at the first that did.
      if (attempt >= ATTEMPTS) throw error;
    }
  }
}

/** Ask `message` of a document, or of an element in one (`on`). Undefined: the element is gone. */
export async function askWorld(
  frame: Frame,
  message: unknown,
  { on, timeout }: { on?: Locator | ElementHandle; timeout: number },
): Promise<unknown> {
  const engine = await openWorld(frame.page().context());
  const send = async (code?: string) => {
    const body = Buffer.from(JSON.stringify({ code, message })).toString("base64");
    const selector = `${engine}=${body}`;
    const text =
      on && "$" in on
        ? await (await on.$(selector))?.textContent()
        : await (on ?? frame).locator(selector).textContent({ timeout });
    return text ? JSON.parse(text) : undefined;
  };
  const answer = await send();
  return answer?.load ? send(PAGE_SIDE) : answer;
}
