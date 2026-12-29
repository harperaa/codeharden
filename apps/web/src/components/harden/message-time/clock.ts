import { useSyncExternalStore } from "react";

/**
 * One clock for every timestamp on the page: it ticks at each new minute while something shows
 * a timestamp, and reads the time again when the tab comes back to the front or the window gets
 * focus (a background tab's timers are slowed, and a computer that slept fires them late). Each
 * tick reads `Date.now()` afresh, so a late tick never shows a stale minute.
 */
const listeners = new Set<() => void>();
let now = Date.now();
let timer: ReturnType<typeof setTimeout> | null = null;

function emit() {
  now = Date.now();
  for (const l of listeners) l();
}

function schedule() {
  // Just past the next whole minute, so "3 min ago" turns over with the clock.
  const wait = 60_000 - (Date.now() % 60_000) + 50;
  timer = setTimeout(() => {
    emit();
    schedule();
  }, wait);
}

function onWake() {
  if (typeof document === "undefined" || document.visibilityState === "visible") emit();
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  if (listeners.size === 1) {
    now = Date.now();
    schedule();
    document.addEventListener("visibilitychange", onWake);
    window.addEventListener("focus", onWake);
    window.addEventListener("pageshow", onWake);
  }
  return () => {
    listeners.delete(listener);
    if (listeners.size > 0) return;
    if (timer) clearTimeout(timer);
    timer = null;
    document.removeEventListener("visibilitychange", onWake);
    window.removeEventListener("focus", onWake);
    window.removeEventListener("pageshow", onWake);
  };
}

const snapshot = () => now;

/** The page's shared clock, in ms; re-renders the caller once a minute (see above). */
export function useMinuteClock(): number {
  return useSyncExternalStore(subscribe, snapshot, snapshot);
}
