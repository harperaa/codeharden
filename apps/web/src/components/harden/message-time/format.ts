import { ago } from "@/lib/format";

/** Where the viewer is: their locale and time zone (`undefined`: the browser's own). */
export interface TimeZoneOptions {
  locale?: string;
  timeZone?: string;
}

/** What a conversation's timestamp shows. */
export interface MessageTime {
  /** The time in the viewer's zone: `6:49 PM`, with the date on another day: `Mon, Nov 30, 6:49 PM`. */
  time: string;
  /** How long ago, in the app's own words: `just now`, `3 min ago`, `yesterday`, `5 days ago`. */
  relative: string;
  /** The full date and time with the zone's name, for the tooltip. */
  full: string;
  /** The instant as ISO 8601, for `<time dateTime>`. */
  dateTime: string;
}

const formatters = new Map<string, Intl.DateTimeFormat>();

function formatter(
  { locale, timeZone }: TimeZoneOptions,
  kind: string,
  options: Intl.DateTimeFormatOptions,
): Intl.DateTimeFormat {
  // A formatter keeps the zone it was made in: key it by the zone in effect now, so a viewer who
  // changes the system's time zone gets new ones.
  const zone = timeZone ?? new Intl.DateTimeFormat().resolvedOptions().timeZone;
  const key = `${locale ?? ""}|${zone}|${kind}`;
  let f = formatters.get(key);
  if (!f) {
    f = new Intl.DateTimeFormat(locale, { ...options, timeZone: zone });
    formatters.set(key, f);
  }
  return f;
}

/**
 * The calendar day of `ms` in the zone, as a day count (UTC midnight of that date / one day).
 * Read with a fixed locale, Gregorian calendar and Latin digits, whatever the viewer's locale
 * writes, so the numbers always parse.
 */
function dayNumber(ms: number, { timeZone }: TimeZoneOptions): { day: number; year: number } {
  const parts = formatter({ locale: "en-US-u-ca-gregory-nu-latn", timeZone }, "ymd", {
    year: "numeric",
    month: "numeric",
    day: "numeric",
  }).formatToParts(ms);
  const get = (type: string) => Number(parts.find((p) => p.type === type)?.value);
  const year = get("year");
  return { day: Date.UTC(year, get("month") - 1, get("day")) / 86_400_000, year };
}

/**
 * The timestamp of a message or a turn: its time in the viewer's zone and locale (12- or 24-hour
 * as the locale has it), the date only when it isn't today (the year only when it isn't this
 * year), and how long ago. `now` is the page's clock; a time ahead of it (a skewed clock) reads
 * "just now", never "in 2 min". An absent or unreadable time gives `null`: nothing is shown.
 * Pure: the same inputs always give the same strings.
 */
export function messageTime(
  iso: string | null | undefined,
  now: number,
  zone: TimeZoneOptions = {},
): MessageTime | null {
  if (!iso) return null;
  const ms = Date.parse(iso);
  if (Number.isNaN(ms)) return null;
  const at = dayNumber(ms, zone);
  const today = dayNumber(now, zone);
  const clock = { hour: "numeric", minute: "2-digit" } as const;
  const time =
    at.day === today.day
      ? formatter(zone, "time", clock).format(ms)
      : at.year === today.year
        ? formatter(zone, "day", {
            weekday: "short",
            day: "numeric",
            month: "short",
            ...clock,
          }).format(ms)
        : formatter(zone, "year", {
            day: "numeric",
            month: "short",
            year: "numeric",
            ...clock,
          }).format(ms);
  return {
    time,
    relative: ago(new Date(ms).toISOString(), Math.max(now, ms)),
    full: formatter(zone, "full", { dateStyle: "full", timeStyle: "long" }).format(ms),
    dateTime: new Date(ms).toISOString(),
  };
}
