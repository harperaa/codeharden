import { CommandError } from "../errors";
import type { Doc, Documents } from "./documents";

/** What an agent reads when its input wasn't sent: what happened, and what to do next. */

/** What input is aimed at. */
export type Aim =
  | { at: "keys" }
  | { at: "point"; x: number; y: number }
  | { at: "script" }
  | { at: "element"; ref: string; doc: Doc };

/** How a refusal says what was not done, and what to do after reading again. */
export const DOING: Record<Aim["at"], [done: string, next: string]> = {
  keys: ["typed", "type"],
  point: ["clicked", "act"],
  script: ["run", "run it"],
  element: ["done", "act on it"],
};

/** A page's address as a person names it: the host, or what it is. */
export function siteOf(url: string): string {
  try {
    const { host, protocol } = new URL(url);
    return host || (protocol === "about:" ? "a blank page" : `a ${protocol} page`);
  } catch {
    return "another page";
  }
}

/** Input that would reach, or did reach, something else than what the agent knows. */
export function elsewhere(aim: Aim, tabId: string, where: string, reached = false): CommandError {
  const [done, next] = DOING[aim.at];
  const effect = reached ? "" : ` Nothing was ${done}.`;
  return new CommandError(
    "page_changed",
    `${where}${effect} Read tab ${tabId} again with browser_snapshot, then ${next}.`,
  );
}

/** What happened to a document the agent knew, and what to do next. */
export async function changed(
  documents: Documents,
  aim: Aim,
  tabId: string,
  was: Doc,
  how: "before" | "cut off" | "overtaken" = "before",
): Promise<CommandError> {
  const [done, next] = DOING[aim.at];
  const gone = was.frame.isDetached();
  const now = gone ? null : await documents.current(was.frame).catch(() => null);
  const what = was.embedded ? `A frame in tab ${tabId}` : `Tab ${tabId}`;
  const happened = !now
    ? "went away"
    : siteOf(was.url) === siteOf(now.url)
      ? `loaded another page of ${siteOf(now.url)}`
      : `went to ${siteOf(now.url)} (it was ${siteOf(was.url)})`;
  const ref = aim.at === "element" ? aim.ref : undefined;
  const [when, effect] = {
    before: [
      "since you last read it",
      ref ? `${ref} was on the page before, so nothing was done` : `Nothing was ${done}`,
    ],
    "cut off": ["while this was being done", "It may not have been finished"],
    overtaken: ["just as this was sent", "It may have reached the new page instead"],
  }[how];
  return new CommandError(
    ref && how === "before" ? "stale_ref" : "page_changed",
    `${what} ${happened} ${when}. ${effect}. Read it again with browser_snapshot, then ${next}.`,
  );
}
