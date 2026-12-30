import type { DenEngine } from "../model/engine";

/** Set once somebody has written here: from then on a field needs no explanation. */
const KEY = "codeden.den.wrote";
/** For when nothing can be stored. */
let hereAlready = false;

export function hasWritten(engine: DenEngine): boolean {
  if (hereAlready || engine.state.messages.some((message) => message.from === "you")) return true;
  try {
    return localStorage.getItem(KEY) !== null;
  } catch {
    return false;
  }
}

export function rememberWritten(): void {
  hereAlready = true;
  try {
    localStorage.setItem(KEY, "1");
  } catch {
    // The field only explains itself once more, next time.
  }
}
