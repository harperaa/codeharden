import { dayKey } from "../../services/usage/aggregate";

/**
 * Cutting a run at local midnights, for the compute ledger (`compute.ts`, split out to keep it
 * under the size guideline): each day's share of a run is booked to that day.
 */

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;

/**
 * The start of the local day after the one `from` falls on: its midnight, which is on a whole
 * minute in every timezone. Steps by hours, then by minutes.
 */
function nextDayStart(from: number, tz: string): number {
  const day = dayKey(from, tz);
  let t = Math.floor(from / MINUTE) * MINUTE;
  while (dayKey(t + HOUR, tz) === day) t += HOUR;
  while (dayKey(t + MINUTE, tz) === day) t += MINUTE;
  return t + MINUTE;
}

/** The run's span cut at local midnights: each day and its milliseconds. */
export function daySpans(start: number, end: number, tz: string): { day: string; ms: number }[] {
  const spans: { day: string; ms: number }[] = [];
  let at = start;
  while (at < end) {
    const next = Math.min(end, nextDayStart(at, tz));
    spans.push({ day: dayKey(at, tz), ms: next - at });
    at = next;
  }
  if (spans.length === 0) spans.push({ day: dayKey(start, tz), ms: 0 });
  return spans;
}

/**
 * `total` shared out by `weights`, whole numbers that add up to it; null stays null. Each part is
 * the rounded running total minus the one before it, so no part is negative and a weight of 0
 * gets 0 (rounding each part alone could book more than `total` before the last day, leaving
 * that day a negative share).
 */
export function share(total: number | null, weights: number[]): (number | null)[] {
  if (total === null) return weights.map(() => null);
  const sum = weights.reduce((a, w) => a + w, 0);
  if (sum === 0) return weights.map((_, i) => (i === 0 ? total : 0));
  let weightSoFar = 0;
  let bookedSoFar = 0;
  return weights.map((w, i) => {
    weightSoFar += w;
    const upTo = i === weights.length - 1 ? total : Math.round((total * weightSoFar) / sum);
    const part = upTo - bookedSoFar;
    bookedSoFar = upTo;
    return part;
  });
}
