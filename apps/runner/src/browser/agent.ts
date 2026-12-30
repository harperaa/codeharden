import { randomUUID } from "node:crypto";
import {
  type BrowserDialog,
  type BrowserPageChanges,
  type BrowserTab,
  MAX_FOCUS_TYPE_CHARS,
} from "@codeden/contracts";
import type { JSHandle, Page } from "playwright-core";
import { CommandError } from "../errors";
import type { Aimed } from "./acting";
import { type ActionResult, act } from "./action";
import { indicate } from "./agent-pointer";
import type { MouseButton } from "./delivery";
import { failureReason, isTimeout } from "./failure";
import { fill } from "./fill";
import type { By } from "./looks";
import type { BrowserSession } from "./session";
import { findSpot } from "./spot";
import { normalizeUrl } from "./urls";

/**
 * The tab an agent command acts on, refused while a dialog pauses its page: the page can't
 * answer until the dialog is, so the command would only hang.
 */
export function target(session: BrowserSession, tabId?: string): { tabId: string; page: Page } {
  const id = session.tabId(tabId);
  session.dialogs.assertNone(id);
  return { tabId: id, page: session.page(id) };
}

/** An element that moves away from the pointer is followed this many times in all. */
const CLICK_ATTEMPTS = 3;

/** Limits applied to `evaluate` (§12.2 agent tools). */
export interface EvaluateGuard {
  /** When false, `evaluate` is refused. Default true. */
  enabled: boolean;
  timeoutMs: number;
  /** The JSON result is cut to this many characters. */
  maxResultChars: number;
}

export const DEFAULT_EVALUATE_GUARD: EvaluateGuard = {
  enabled: true,
  timeoutMs: 5_000,
  maxResultChars: 20_000,
};

/**
 * The element behind a ref, in the very document it was shown in, with its tab in front so the
 * panel follows the agent. Fails at once when that document or the element is gone.
 */
export async function aimAt(
  session: BrowserSession,
  by: By,
  ref: string,
  tabId?: string,
  front = true,
): Promise<Aimed> {
  const { tabId: id, page } = target(session, session.looks.tabForRef(ref, tabId));
  const { doc, raw } = await session.looks.docOf(by, ref);
  const locator = page.getByRef(raw);
  const gone = () =>
    new CommandError(
      "stale_ref",
      `${ref} is not on the page now. Take a new browser_snapshot and use a ref from it.`,
    );
  if ((await locator.count()) === 0) throw gone();
  const el = await locator.elementHandle({ timeout: 1_000 }).catch(() => null);
  const node = randomUUID();
  // Its own document gives the element a name, so it is not one of the next page's.
  const own = el && (await session.looks.documents.in(doc, "name", { node }, el).catch(() => null));
  if (!el || !own) throw gone();
  if (front && id !== session.tabId()) await session.activate(id);
  return { tabId: id, page, el, node, aim: { at: "element", ref, doc } };
}

/**
 * Act on an element an agent aimed at (`aimAt`). When it can't be done, says why
 * (`failureReason`); a `CommandError` the action throws (its own checks) is passed on as it is.
 */
export async function onElement<T>(
  session: BrowserSession,
  by: By,
  { tabId, el, aim }: Aimed,
  action: () => Promise<T>,
): Promise<T> {
  const started = performance.now();
  try {
    return await session.acting.onElement(by, tabId, aim, action);
  } catch (error) {
    if (error instanceof CommandError) throw error;
    const after = isTimeout(error)
      ? ` after ${Math.round((performance.now() - started) / 1000)} s`
      : "";
    throw new CommandError(
      "action_failed",
      `Action on ${aim.ref} failed${after}: ${failureReason(error)}.`,
    );
  } finally {
    void el.dispose().catch(() => undefined);
  }
}

/** Click an element, once: where it can be is found out without the page hearing of it. */
export async function clickElement(
  session: BrowserSession,
  aimed: Aimed,
  { button, clicks = 1 }: { button?: MouseButton; clicks?: number } = {},
): Promise<void> {
  for (let attempt = 1; attempt <= CLICK_ATTEMPTS; attempt++) {
    const at = await findSpot(session.looks.documents, aimed, {
      timeoutMs: session.actionTimeoutMs,
    });
    if (await session.acting.clickAt(aimed, at, button, clicks)) return;
  }
  throw new Error("it kept moving away from the pointer, so it was not clicked");
}

export async function click(
  session: BrowserSession,
  by: By,
  ref: string,
  opts: { tabId?: string; button?: MouseButton; doubleClick?: boolean } = {},
): Promise<ActionResult> {
  const aimed = await aimAt(session, by, ref, opts.tabId);
  const options = { button: opts.button, clicks: opts.doubleClick ? 2 : 1 };
  return act(session, by, aimed.tabId, async () => {
    await indicate(session, aimed.tabId, aimed.el, "click");
    await onElement(session, by, aimed, () => clickElement(session, aimed, options));
  });
}

/** Move the pointer onto an element and leave it there. */
export async function hover(
  session: BrowserSession,
  by: By,
  ref: string,
  tabId?: string,
): Promise<ActionResult> {
  const aimed = await aimAt(session, by, ref, tabId);
  return act(session, by, aimed.tabId, async () => {
    await indicate(session, aimed.tabId, aimed.el, "hover");
    await onElement(session, by, aimed, async () => {
      const timeoutMs = session.actionTimeoutMs;
      const at = await findSpot(session.looks.documents, aimed, { timeoutMs, enabled: false });
      await session.acting.hoverAt(aimed, at);
    });
  });
}

/** The tab for input that names no element, in front. */
export async function inputTarget(session: BrowserSession, by: By, tabId?: string) {
  const tab = target(session, session.looks.tabForInput(by, tabId));
  if (tab.tabId !== session.tabId()) await session.activate(tab.tabId);
  return tab;
}

/**
 * Replace the value of an editable element; `submit` presses Enter afterwards. Without a ref,
 * type the text as key presses into whatever has focus (a canvas editor, a game, a field
 * clicked at coordinates).
 */
export async function type(
  session: BrowserSession,
  by: By,
  ref: string | undefined,
  text: string,
  opts: { tabId?: string; submit?: boolean } = {},
): Promise<ActionResult> {
  if (ref === undefined) {
    if (text.length > MAX_FOCUS_TYPE_CHARS) {
      throw new CommandError(
        "invalid_text",
        `Without a ref, type at most ${MAX_FOCUS_TYPE_CHARS} characters`,
      );
    }
    const { tabId, page } = await inputTarget(session, by, opts.tabId);
    return act(session, by, tabId, () =>
      sayWhy("Typing at the focused element failed", async () => {
        await indicate(session, tabId, page.locator(":focus").first(), "type");
        const keys = [...text].map((char) => () => page.keyboard.type(char));
        if (opts.submit) keys.push(() => page.keyboard.press("Enter"));
        await session.acting.keys(by, tabId, keys);
      }),
    );
  }
  const aimed = await aimAt(session, by, ref, opts.tabId);
  return act(session, by, aimed.tabId, async () => {
    await indicate(session, aimed.tabId, aimed.el, "type");
    await onElement(session, by, aimed, async () => {
      await fill(session.looks.documents, { ...aimed, doc: aimed.aim.doc }, text);
      if (opts.submit) await pressEnter(session, by, aimed);
    });
  });
}

/**
 * Press Enter on an element. The browser's own key is the truest, but it goes to what has the
 * focus. With a frame of another site on the page, which could take it, Enter is done inside the
 * element's document instead.
 */
async function pressEnter(session: BrowserSession, by: By, aimed: Aimed): Promise<void> {
  const { tabId, node, el, aim, page } = aimed;
  if (await session.acting.hasStrangers(tabId, aim.doc)) {
    await session.looks.documents.in(aim.doc, "enter", { node });
    return;
  }
  await el.focus();
  await session.acting.keys(by, tabId, [() => page.keyboard.press("Enter")]);
}

/** Press a key or chord (`Enter`, `Control+A`) on whatever has focus. */
export async function press(
  session: BrowserSession,
  by: By,
  key: string,
  tabId?: string,
): Promise<ActionResult> {
  const tab = await inputTarget(session, by, tabId);
  return act(session, by, tab.tabId, () =>
    sayWhy(`Could not press ${key}`, async () => {
      await indicate(session, tab.tabId, tab.page.locator(":focus").first(), "press");
      await session.acting.keys(by, tab.tabId, [() => tab.page.keyboard.press(key)]);
    }),
  );
}

async function sayWhy(what: string, action: () => Promise<void>): Promise<void> {
  try {
    await action();
  } catch (error) {
    if (error instanceof CommandError) throw error;
    throw new CommandError("action_failed", `${what}: ${failureReason(error)}`);
  }
}

/**
 * `browser.dialog`: answer dialog `dialogId`, and only that one (`no_dialog` once it closed). An
 * agent then hears what the page did with the answer: what changed, and the `next` dialog if it
 * opened one.
 */
export async function answerDialog(
  session: BrowserSession,
  answer: {
    dialogId: string;
    accept: boolean;
    promptText?: string;
    by?: "agent" | "viewer";
  } & By,
): Promise<{ dialog: BrowserDialog; next?: BrowserDialog; changes?: BrowserPageChanges }> {
  const by = answer.by ?? "agent";
  const reply = () =>
    session.dialogs.answer(answer.dialogId, {
      accept: answer.accept,
      promptText: answer.promptText,
      by,
    });
  const open = session.dialogs.list().find((d) => d.dialogId === answer.dialogId);
  // A person in the panel sees what happens next; a dialog that is gone fails in `answer`.
  if (by === "viewer" || !open) return { dialog: await reply() };
  const { dialog: next, changes } = await act(session, answer, open.tabId, reply);
  return { dialog: open, ...(next ? { next } : {}), ...(changes ? { changes } : {}) };
}

/**
 * Run a navigation on `tabId` and wait until the new page settled. The caller names the address,
 * so only the rest of what changed is reported.
 */
async function navigating(
  session: BrowserSession,
  tabId: string,
  navigation: () => Promise<unknown>,
  by?: By,
): Promise<ActionResult> {
  const { dialog, changes } = await act(session, by, tabId, navigation);
  const { url: _url, title: _title, ...rest } = changes ?? {};
  return {
    tabId,
    ...(dialog ? { dialog } : {}),
    ...(Object.keys(rest).length > 0 ? { changes: rest } : {}),
  };
}

/** `browser.navigate`: open `url` in a tab, or in a new one when the last tab was closed. */
export async function navigate(
  session: BrowserSession,
  url: string,
  tabId?: string,
  by?: By,
): Promise<ActionResult & { url: string; status: number | null }> {
  normalizeUrl(url);
  if (tabId === undefined && session.listTabs().length === 0) await session.openTab();
  const id = session.tabId(tabId);
  let status: number | null = null;
  const result = await navigating(session, id, async () => {
    ({ status } = await session.navigate(url, id));
  });
  if (by?.agent) await session.looks.opened(by, id, normalizeUrl(url));
  return { url: session.tab(id).url, status, ...result };
}

/** `browser.history`: back, forward, reload or stop. */
export async function history(
  session: BrowserSession,
  action: "back" | "forward" | "reload" | "stop",
  tabId?: string,
  by?: By,
): Promise<ActionResult & { url: string }> {
  const id = session.tabId(tabId);
  if (action === "stop") return { url: await session.stop(id) };
  const result = await navigating(session, id, () => session.history(action, id), by);
  return { url: session.tab(id).url, ...result };
}

/** Open `url` in a new tab, in front. */
export async function openInNewTab(
  session: BrowserSession,
  url: string,
  by?: By,
): Promise<ActionResult & { tab: BrowserTab }> {
  // Refused before the tab opens, so a bad address leaves no empty tab behind.
  normalizeUrl(url);
  const { tabId } = await session.openTab();
  const result = await navigate(session, url, tabId, by);
  const tab = session.tab(tabId);
  return {
    tab,
    ...(result.dialog ? { dialog: result.dialog } : {}),
    ...(result.changes ? { changes: result.changes } : {}),
  };
}

/**
 * Evaluate a JS expression (or function source, which is called) in the tab's page.
 * Guarded: can be disabled, times out, and the JSON result is size-capped.
 */
export async function evaluate(
  session: BrowserSession,
  by: By,
  expression: string,
  guard: EvaluateGuard,
  tabId?: string,
): Promise<{ json: string; truncated: boolean }> {
  if (!guard.enabled) throw new CommandError("forbidden", "evaluate is disabled for this runner");
  const { tabId: id } = target(session, session.looks.tabForInput(by, tabId));
  let timer: NodeJS.Timeout | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(
      () => reject(new CommandError("timeout", `evaluate timed out after ${guard.timeoutMs}ms`)),
      guard.timeoutMs,
    );
  });
  try {
    const value: unknown = await Promise.race([
      session.acting.script(by, id, (doc) => evaluateValue(doc, expression)),
      timeout,
    ]);
    const json = JSON.stringify(value === undefined ? null : value) ?? "null";
    const truncated = json.length > guard.maxResultChars;
    return { json: truncated ? json.slice(0, guard.maxResultChars) : json, truncated };
  } catch (error) {
    if (error instanceof CommandError) throw error;
    const message = error instanceof Error ? error.message.split("\n")[0] : String(error);
    throw new CommandError("evaluate_failed", message ?? "evaluate failed");
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Evaluate an expression; when it yields a function (`() => ...`), call it. CSP-safe. It runs in
 * the document of `doc` or not at all.
 */
async function evaluateValue(doc: JSHandle, expression: string): Promise<unknown> {
  const handle = await doc.evaluateHandle(expression);
  try {
    return await handle.evaluate((v: unknown) => (typeof v === "function" ? v() : v));
  } finally {
    await handle.dispose().catch(() => undefined);
  }
}

export interface WaitOptions {
  tabId?: string;
  selector?: string;
  text?: string;
  networkIdle?: boolean;
  timeoutMs?: number;
}

/** Wait for exactly one condition; resolves `false` on timeout instead of throwing. */
export async function wait(session: BrowserSession, opts: WaitOptions): Promise<boolean> {
  const conditions = [opts.selector, opts.text, opts.networkIdle ? true : undefined];
  if (conditions.filter((c) => c !== undefined).length !== 1) {
    throw new CommandError("invalid_wait", "Give exactly one of selector, text or networkIdle");
  }
  const { page } = target(session, opts.tabId);
  const timeout = opts.timeoutMs ?? session.timeoutMs;
  try {
    if (opts.selector) await page.locator(opts.selector).first().waitFor({ timeout });
    else if (opts.text) await page.getByText(opts.text).first().waitFor({ timeout });
    else await page.waitForLoadState("networkidle", { timeout });
    return true;
  } catch (error) {
    if (error instanceof Error && error.name === "TimeoutError") return false;
    throw new CommandError("action_failed", error instanceof Error ? error.message : String(error));
  }
}
