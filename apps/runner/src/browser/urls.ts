import { browserUrlProblem, completeBrowserUrl } from "@codeden/contracts";
import { CommandError } from "../errors";

/**
 * Validate and normalize a URL for navigation, by the one rule both engines and the server share
 * (`browserUrlProblem`). A bare `host[:port][/path]` gets `http://`; local files,
 * browser-internal pages (`edge://`, `chrome://`, `devtools://`) and `javascript:` are refused.
 *
 * This is the only way to a `file://` page: every navigation the runner makes comes through here
 * (address bar, agents, new tabs, hand-off), and Chromium itself refuses the ones a page starts
 * (a link, a script, a redirect, a frame, `fetch`) from any page this allows.
 */
export function normalizeUrl(input: string): string {
  const problem = browserUrlProblem(input);
  if (problem) throw new CommandError("invalid_url", problem);
  return new URL(completeBrowserUrl(input)).href;
}

/** URL of a local dev server on `port`. */
export function devServerUrl(port: number, path = "/"): string {
  return `http://localhost:${port}${path.startsWith("/") ? path : `/${path}`}`;
}
