import type { ErrorKind } from "@codeden/contracts";
import { unixToIso } from "../util/text";
import type { CodexErrorInfo, RateLimitSnapshot } from "./protocol/v2";

/** Codex error codes worth trying the turn again for (overload, dropped connections). */
const TRANSIENT = new Set([
  "serverOverloaded",
  "internalServerError",
  "rateLimitExceeded",
  "flexUnavailable",
  "httpConnectionFailed",
  "responseStreamConnectionFailed",
  "responseStreamDisconnected",
  "responseTooManyFailedAttempts",
]);

/** The name of a `codexErrorInfo` (a string, or the single key of an object variant). */
function codeOf(info: CodexErrorInfo): string {
  return typeof info === "string" ? info : (Object.keys(info)[0] ?? "other");
}

/** Classify a failed Codex turn by its `codexErrorInfo` (§7.3 `ErrorInfo.kind`). */
export function classifyCodexError(info: CodexErrorInfo | null | undefined): ErrorKind {
  if (!info) return "fatal";
  const code = codeOf(info);
  if (code === "contextWindowExceeded") return "context_full";
  if (code === "usageLimitExceeded") return "usage_limit";
  if (code === "unauthorized") return "auth";
  return TRANSIENT.has(code) ? "transient" : "fatal";
}

/** The `codexErrorInfo` name, for `ErrorInfo.code`. */
export function codexErrorCode(info: CodexErrorInfo | null | undefined): string | undefined {
  return info ? codeOf(info) : undefined;
}

const MONTHS = "Jan Feb Mar Apr May Jun Jul Aug Sep Oct Nov Dec".split(" ");
const AGAIN_AT =
  /[Tt]ry again at (?:([A-Z][a-z]{2}) (\d{1,2})(?:st|nd|rd|th), (\d{4}) )?(\d{1,2}):(\d{2}) ([AP])M/;

/**
 * When a reached usage limit lifts, by Codex's own words: "try again at Dec 26th, 2026 11:59 PM",
 * or only the time when that is today. It says so in this computer's time, also where its
 * rate-limit windows are empty. It leaves the seconds out, so a time that has just passed is now.
 */
export function resetInMessage(message: string, now = new Date()): string | undefined {
  const said = AGAIN_AT.exec(message);
  if (!said) return undefined;
  const [, month, day, year, hour, minute, half] = said;
  const at = new Date(now);
  if (month) {
    const index = MONTHS.indexOf(month);
    if (index < 0) return undefined;
    at.setFullYear(Number(year), index, Number(day));
  }
  at.setHours((Number(hour) % 12) + (half === "P" ? 12 : 0), Number(minute), 0, 0);
  return (at > now ? at : new Date(now.getTime() + 60_000)).toISOString();
}

/**
 * When a reached usage limit lifts, from the latest rate-limit snapshot: the latest reset among
 * the windows that are used up (or any reset, when Codex says a limit is reached but no window
 * shows 100%).
 */
export function usageLimitResetsAt(snapshot: RateLimitSnapshot | undefined): string | undefined {
  if (!snapshot) return undefined;
  const windows = [snapshot.primary, snapshot.secondary].filter((w) => w !== null);
  const full = windows.filter((w) => w.usedPercent >= 100);
  const candidates = (full.length > 0 ? full : windows)
    .map((w) => w.resetsAt)
    .filter((t): t is number => typeof t === "number");
  if (candidates.length === 0) return undefined;
  return unixToIso(full.length > 0 ? Math.max(...candidates) : Math.min(...candidates));
}
