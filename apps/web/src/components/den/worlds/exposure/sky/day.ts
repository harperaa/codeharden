/**
 * One day on the plate. Everything the sky draws is placed by the minute of the day, so the
 * graphics card gets small numbers and the picture needs no dates.
 */
export interface Day {
  /** Its midnight, epoch milliseconds on the server's clock. */
  start: number;
  /** Minutes in it: 1440, or an hour more or less when the clocks change. */
  minutes: number;
  /** Whether this browser keeps the same local time as the server. */
  sameZone: boolean;
}

export const MINUTE = 60_000;
/** "Not over yet", as a minute: later than any day ends. */
export const FOREVER = 1e7;

export function dayFrom(start: number): Day {
  const midnight = new Date(start);
  const sameZone = midnight.getHours() === 0 && midnight.getMinutes() === 0;
  if (!sameZone) return { start, minutes: 1440, sameZone };
  const next = new Date(start);
  next.setDate(next.getDate() + 1);
  return { start, minutes: Math.round((next.getTime() - start) / MINUTE), sameZone };
}

export const minuteOf = (day: Day, at: number) => (at - day.start) / MINUTE;

const two = (n: number) => String(n).padStart(2, "0");

/** "13:12", as a clock beside the server would show it. */
export function clockText(day: Day, minute: number): string {
  if (day.sameZone) {
    const at = new Date(day.start + minute * MINUTE);
    return `${two(at.getHours())}:${two(at.getMinutes())}`;
  }
  const whole = Math.max(0, Math.floor(minute));
  return `${two(Math.floor(whole / 60) % 24)}:${two(whole % 60)}`;
}

/** "24 December", for the plate of a day that is over. */
export function dateText(day: Day): string {
  // Noon, so a browser in another time zone still names the server's date in most of the world.
  const noon = new Date(day.start + (day.minutes / 2) * MINUTE);
  return noon.toLocaleDateString("en-GB", { day: "numeric", month: "long" });
}
