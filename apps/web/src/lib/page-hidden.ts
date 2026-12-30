import { useSyncExternalStore } from "react";
import { platform } from "./platform";

/** The desktop app's window is hidden in the tray, or minimised. */
let windowHidden = false;
const listeners = new Set<() => void>();
let was = pageHidden();

/**
 * Whether nobody can see the page: a tab in the background, or the desktop app's window hidden in
 * the tray or minimised. Ask this instead of `document.hidden`, which stays false in the desktop
 * app (its page runs unthrottled, so notifications and live data arrive in time). What only draws,
 * plays or polls for the eye rests while this is true; what the person is told goes on.
 */
export function pageHidden(): boolean {
  return windowHidden || (typeof document !== "undefined" && document.hidden);
}

/** Calls `listen` whenever `pageHidden` changes; returns the unsubscribe. */
export function onPageHidden(listen: () => void): () => void {
  if (listeners.size === 0) {
    was = pageHidden();
    document.addEventListener("visibilitychange", tell);
  }
  // Its own function each time, so listening twice with one is two subscriptions.
  const listener = () => listen();
  listeners.add(listener);
  return () => {
    if (listeners.delete(listener) && listeners.size === 0)
      document.removeEventListener("visibilitychange", tell);
  };
}

/** `pageHidden` for a component, which renders again when it changes. */
export const usePageHidden = (): boolean => useSyncExternalStore(onPageHidden, pageHidden);

function tell(): void {
  const hidden = pageHidden();
  if (hidden === was) return;
  was = hidden;
  for (const listen of [...listeners]) listen();
}

platform.onWindowShown((shown) => {
  windowHidden = !shown;
  tell();
});
