import type { Page } from "playwright-core";
import { CommandError } from "../errors";
import { COVERED, coveringElement } from "../harden/covering-element";

/**
 * Why an action on a page failed, in words an agent can act on. Playwright's error is a headline
 * ("Timeout 5000ms exceeded") followed by a call log, and the reason is usually only in the log:
 * what covers the element, or that it is hidden or disabled.
 */

// biome-ignore lint/suspicious/noControlCharactersInRegex: strips terminal colours.
const ANSI = /\u001b\[[0-9;]*m/g;
/** `locator.click: `, `page.fill: Error: `: the call, which the message names already. */
const CALL_PREFIX = /^[a-zA-Z]+\.[a-zA-Z]+: (?:Error: )?/;
/** The browser's error page follows a failed navigation well within this. */
const ERROR_PAGE_MS = 300;
/** Longest piece of the page's own HTML quoted back. */
const MAX_ELEMENT = 160;

/** The log lines that name a cause, with what to do about it. */
const CAUSES: [pattern: RegExp, describe: (match: RegExpExecArray) => string][] = [
  [
    COVERED,
    (m) =>
      /^<(?:html|body)\b/.test(m[1] ?? "")
        ? "it doesn't take clicks itself (pointer-events), so the page behind it would get them. Act on another element"
        : `${clip(coveringElement(m[1] ?? "another element"))} covers it. Close or dismiss what covers it, then try again`,
  ],
  [
    /^element is not visible$/,
    () => "it is hidden. Open what contains it first (a menu, a dialog, a tab)",
  ],
  [
    /^element is not enabled$/,
    () => "it is disabled. Do what enables it first (fill the required fields, wait for loading)",
  ],
  [/^element is not editable$/, () => "it is read-only"],
  [
    /^element is outside of the viewport$/,
    () => "it is outside the page's visible area and can't be scrolled into view",
  ],
  [
    /^element is not stable$/,
    () => "it keeps moving. Wait for its animation to end with browser_wait, then try again",
  ],
  [
    // Also after an answer that carries no page (204): Playwright then waits for one all the same.
    /^waiting for "(.+)" navigation to finish/,
    (m) =>
      `the tab still waits for ${clip(m[1] ?? "a page")}, which may never come. If a browser_wait doesn't help, reload the tab with browser_tabs (what was typed in it is lost)`,
  ],
  [
    /^element (?:was detached from|is not attached to) the DOM/i,
    () => "the page replaced it. Take a new browser_snapshot for its new ref",
  ],
];

const clip = (text: string) =>
  text.length > MAX_ELEMENT ? `${text.slice(0, MAX_ELEMENT)}…` : text;

/** The cause of a failed page action, without a full stop: from the call log, else the headline. */
export function failureReason(error: unknown): string {
  const raw = (error instanceof Error ? error.message : String(error)).replace(ANSI, "");
  if (/\b(?:Page|Target) crashed\b/.test(raw)) {
    return "the page crashed. Close its tab and open a new one with browser_tabs";
  }
  const log = raw.split("\n");
  const [headline = ""] = log;
  // "2 × waiting for ..." repeats collapse in the log; the marker isn't part of the cause.
  const lines = log.map((line) =>
    line
      .replace(/^[\s-]*(?:\d+ × )?/, "")
      .replace(CALL_PREFIX, "")
      .trim(),
  );
  // The last word counts: an element first hidden, then covered, is covered now.
  for (const line of lines.toReversed()) {
    for (const [pattern, describe] of CAUSES) {
      const match = pattern.exec(line);
      if (match) return describe(match);
    }
  }
  return headline.replace(CALL_PREFIX, "").replace(/\.$/, "");
}

/**
 * A navigation that failed, in one line, with what to do when no server answered. One that was
 * stopped, or overtaken by the next, is `navigation_aborted`: whoever did that knows already.
 */
function navigationError(what: string, error: unknown): CommandError {
  const reason = failureReason(error);
  if (/ERR_ABORTED|interrupted by another navigation/.test(reason)) {
    return new CommandError(
      "navigation_aborted",
      `Could not ${what}: it was stopped, or another navigation took over.`,
    );
  }
  const hint = reason.includes("ERR_CONNECTION_REFUSED")
    ? " Nothing is listening there: start the server first, or check the port."
    : "";
  return new CommandError("navigation_failed", `Could not ${what}: ${reason}.${hint}`);
}

/**
 * Report a failed navigation once the browser's error page is there: until then that page would
 * cut off the next navigation.
 */
export async function failNavigation(page: Page, what: string, error: unknown): Promise<never> {
  const failure = navigationError(what, error);
  if (failure.code === "navigation_failed") {
    await page
      .waitForEvent("framenavigated", {
        predicate: (frame) => frame === page.mainFrame(),
        timeout: ERROR_PAGE_MS,
      })
      .catch(() => undefined);
  }
  throw failure;
}

/** The address was a file to download, so the navigation ended without a page. */
export function isDownload(error: unknown): boolean {
  return error instanceof Error && error.message.includes("Download is starting");
}

/** True for Playwright's own timeout errors. */
export function isTimeout(error: unknown): boolean {
  return error instanceof Error && error.name === "TimeoutError";
}
