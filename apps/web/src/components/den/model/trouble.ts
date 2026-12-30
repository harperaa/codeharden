/** Why something didn't get through while the server is gone. True only until it is back. */
export const UNREACHABLE = "CodeDen can't be reached right now.";

/** The same trouble once the server is back: what failed still did, but no longer for that reason. */
export const onceBack = (trouble: string): string =>
  trouble.replace(UNREACHABLE, "CodeDen can be reached again.");

/** Longer than this it is no longer a reason but a report. */
const LONGEST_REASON = 200;

/** What didn't work, and why in the server's own words when it gave a reason. */
export function troubleText(what: string, reason: unknown): string {
  const why = reason instanceof Error ? reason.message.trim() : "";
  if (!why || why.length > LONGEST_REASON) return what;
  return `${what} ${why}${/[.!?]$/.test(why) ? "" : "."}`;
}
