import type { HomeView } from "@codeden/contracts";

/**
 * Which view `/` opens (§13): the full app, or the Den (`settings.den.home`). Only opening CodeDen
 * at `/` goes to the Den; moving to Home inside the full app stays there, so "Open full app" never
 * bounces back. Leaving the Den for the full app also holds for this tab's reloads, until the Den
 * is opened again.
 */
const HOME_KEY = "codeden.home";
const LEFT_KEY = "codeden.den.left";
const PAGE_KEY = "codeden.den.from";

/** The page this load of CodeDen began on, until it has been used. */
let opening = typeof window !== "undefined" && window.location.pathname === "/";

function read(storage: () => Storage, key: string): string | null {
  try {
    return storage().getItem(key);
  } catch {
    return null;
  }
}

function write(storage: () => Storage, key: string, value: string | null): void {
  try {
    if (value === null) storage().removeItem(key);
    else storage().setItem(key, value);
  } catch {
    // Without storage the settings from the server decide, a moment later.
  }
}

const local = () => window.localStorage;
const session = () => window.sessionStorage;

/** Kept in the browser, so the next load goes straight to it without waiting for the server. */
export function rememberHomeView(home: HomeView): void {
  write(local, HOME_KEY, home === "den" ? "den" : null);
}

/** The page of the full app on screen, to come back to from the Den. Kept for this tab only. */
export function rememberPage(href: string): void {
  if (!/^\/(?:den|setup)\b/.test(href)) write(session, PAGE_KEY, href);
}

/** Where the full app was left, or Home. */
export const pageLeft = () => read(session, PAGE_KEY) ?? "/";

/** The person asked for the full app from the Den. */
export function leftDen(): void {
  opening = false;
  write(session, LEFT_KEY, "1");
}

/** The Den is on screen: from now on `/` opens it again. */
export function enteredDen(): void {
  opening = false;
  write(session, LEFT_KEY, null);
}

/**
 * Whether this visit to `/` opens the Den. `home` is the setting once the server has sent it;
 * without it, what this browser remembers. True at most once per load of the page.
 */
export function opensDen(home?: HomeView): boolean {
  if (!opening || read(session, LEFT_KEY) !== null) return false;
  const den = (home ?? read(local, HOME_KEY)) === "den";
  if (den || home !== undefined) opening = false;
  return den;
}
