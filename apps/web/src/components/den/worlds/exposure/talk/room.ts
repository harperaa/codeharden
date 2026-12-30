import type { Layout } from "../sky/layout";
import type { Turn } from "./turn";

/** The share of the conversation's height, around its middle, that its fades leave clear. */
const CLEAR = 0.66;
/** The same for any other question, which may reach a little into them. */
const NEARLY_CLEAR = 0.8;
/** The height of those fades once it takes more room, in pixels. */
const FADE = 40;
/** How wide it may get, in pixels. */
const WIDE = 680;
/** Kept free above it. */
const EDGE = 8;

/**
 * Gives the conversation the room that an open question needs to be read whole, with its answers:
 * usually it has that, and otherwise it grows out over the sky for as long as the question is
 * there. Only what doesn't fit the window either scrolls. Says whether its size changed.
 */
export function roomFor(log: HTMLElement, turn: Turn | null, layout: Layout): boolean {
  const { style, classList } = log;
  const wasTall = classList.contains("tall");
  const before = log.clientHeight;
  classList.remove("tall");
  for (const name of ["top", "left", "width", "height"]) style.removeProperty(name);
  const ask = turn?.ask;
  if (!turn || !ask) return wasTall;

  const { body } = turn;
  /** The height of the exchange with all of the text in it. */
  const whole = () => body.offsetHeight + (ask.missing ?? 0);
  const height = log.clientHeight;
  const clear = height * (ask.missing === null ? NEARLY_CLEAR : CLEAR);
  if (whole() <= clear) {
    ask.fit(body, clear);
    return wasTall;
  }

  classList.add("tall");
  const { shape, poleX, poleY, horizon } = layout;
  if (shape === "wide") {
    // It stays centred on the still point, and gets wider first: a command breaks less often.
    const wide = Math.min(WIDE, layout.width - EDGE * 4);
    style.width = `${wide}px`;
    style.left = `${poleX - wide / 2}px`;
    const half = Math.min(poleY - EDGE, horizon - poleY);
    const tall = Math.max(height, Math.min(whole() + FADE * 2, half * 2));
    style.height = `${tall}px`;
    style.top = `${poleY - tall / 2}px`;
  } else {
    const bottom = log.offsetTop + height;
    const tall = Math.max(height, Math.min(whole() + FADE * 2, bottom - EDGE));
    style.height = `${tall}px`;
    style.top = `${bottom - tall}px`;
  }
  ask.fit(body, log.clientHeight - FADE * 2);
  return !wasTall || log.clientHeight !== before;
}
