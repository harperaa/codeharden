/**
 * Whether this browser may play the Den's sound: one choice for every world that has any. Off
 * until somebody switches it on.
 */
const KEY = "codeden.den.sound";
/** Each world had a choice of its own before; either one counts as wanting to hear them. */
const BEFORE = ["codeden.den.lights.sound", "codeden.den.strings.sound"];

export function wantsSound(): boolean {
  try {
    const own = localStorage.getItem(KEY);
    if (own !== null) return own === "on";
    return BEFORE.some((key) => localStorage.getItem(key) === "on");
  } catch {
    return false;
  }
}

export function rememberSound(on: boolean): void {
  try {
    localStorage.setItem(KEY, on ? "on" : "off");
  } catch {
    // Without storage it is off again next time.
  }
}
