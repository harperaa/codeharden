import type { DenEngine } from "./model/engine";

/**
 * Whether the Den's controls show (`WorldHost.awake`). At rest there is only the picture and the
 * conversation; the controls come when a person reaches for them and go again by themselves.
 */
export interface Awake {
  readonly value: boolean;
  on(listen: () => void): () => void;
  /** Keeps them showing for a reason of its own (the panel is open), until it is over. */
  hold(reason: string, on: boolean): void;
  destroy(): void;
}

/** How near an edge the pointer has to come, in CSS pixels. */
const EDGE = 120;
/** How long they stay after the last movement; a finger needs longer to get there. */
const REST_MS = 2_500;
const TOUCH_REST_MS = 6_000;
const FIRST_VISIT_MS = 8_000;
const SEEN_KEY = "codeden.den.seen";

/** The parts that press or type, where a tap means that and not "show me the controls". */
const INTERACTIVE = "a, button, input, textarea, select, [role='button'], [contenteditable]";

export function createAwake({
  area,
  controls,
  engine,
}: {
  area: HTMLElement;
  controls: HTMLElement;
  engine: DenEngine;
}): Awake {
  const listeners = new Set<() => void>();
  const holds = new Set<string>();
  let value = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  /** A finger pressed a control nobody could see: that press only shows it. */
  let swallowClick = false;

  const settle = () => {
    const next = holds.size > 0;
    if (next === value) return;
    value = next;
    for (const listen of [...listeners]) listen();
  };
  const hold = (reason: string, on: boolean) => {
    if (on) holds.add(reason);
    else holds.delete(reason);
    settle();
  };
  const reach = (forMs: number) => {
    clearTimeout(timer);
    timer = setTimeout(() => hold("reached", false), forMs);
    hold("reached", true);
  };
  const isControl = (target: EventTarget | null) =>
    target instanceof Element &&
    (controls.contains(target) || target.closest("[data-control]") !== null);

  const onMove = (event: PointerEvent) => {
    if (event.pointerType === "touch") return;
    const over = isControl(event.target);
    hold("over", over);
    const box = area.getBoundingClientRect();
    const nearest = Math.min(
      event.clientX - box.left,
      box.right - event.clientX,
      event.clientY - box.top,
      box.bottom - event.clientY,
    );
    if (over || nearest < EDGE) reach(REST_MS);
  };
  const onLeave = () => hold("over", false);
  const onDown = (event: PointerEvent) => {
    const touch = event.pointerType === "touch";
    const { target } = event;
    swallowClick = touch && !value && isControl(target);
    const empty = target instanceof Element && target.closest(INTERACTIVE) === null;
    if (empty || isControl(target)) reach(touch ? TOUCH_REST_MS : REST_MS);
  };
  const onClick = (event: MouseEvent) => {
    if (!swallowClick) return;
    swallowClick = false;
    event.preventDefault();
    event.stopPropagation();
  };
  /** Keyboard focus anywhere but the conversation and its field: someone is looking around. */
  const onFocus = () => {
    const focused = document.activeElement;
    const looking =
      focused instanceof Element &&
      (area.contains(focused) || controls.contains(focused)) &&
      focused.matches(":focus-visible") &&
      !focused.matches("textarea, input") &&
      focused.closest("[role='log']") === null;
    hold("focus", looking);
  };
  const onBlur = () => hold("focus", false);
  /** Typing: nothing should come between the person and their words. */
  const onType = () => {
    clearTimeout(timer);
    hold("reached", false);
  };

  area.addEventListener("pointermove", onMove, { passive: true });
  area.addEventListener("pointerleave", onLeave);
  area.addEventListener("pointerdown", onDown, { passive: true });
  area.addEventListener("click", onClick, true);
  area.addEventListener("focusin", onFocus);
  area.addEventListener("focusout", onBlur);
  area.addEventListener("input", onType);
  const stopped = () => hold("stopped", engine.state.stopped);
  const offs = [
    engine.on("stopped", stopped),
    engine.on("resumed", stopped),
    engine.on("reset", stopped),
  ];
  stopped();
  if (firstVisit()) reach(FIRST_VISIT_MS);

  return {
    get value() {
      return value;
    },
    on(listen) {
      listeners.add(listen);
      return () => listeners.delete(listen);
    },
    hold,
    destroy() {
      clearTimeout(timer);
      area.removeEventListener("pointermove", onMove);
      area.removeEventListener("pointerleave", onLeave);
      area.removeEventListener("pointerdown", onDown);
      area.removeEventListener("click", onClick, true);
      area.removeEventListener("focusin", onFocus);
      area.removeEventListener("focusout", onBlur);
      area.removeEventListener("input", onType);
      for (const off of offs) off();
      listeners.clear();
    },
  };
}

/** The introduction shows where the controls are, so they needn't show themselves first. */
export function skipFirstVisit(): void {
  firstVisit();
  first = false;
}

let first: boolean | undefined;
/**
 * Whether this browser opens the Den for the first time: the controls introduce themselves. Asked
 * once per load of the page, so whoever looks again in the same visit gets the same answer.
 */
function firstVisit(): boolean {
  if (first !== undefined) return first;
  try {
    first = localStorage.getItem(SEEN_KEY) === null;
    localStorage.setItem(SEEN_KEY, "1");
  } catch {
    // Without storage every visit is like the first.
    first = true;
  }
  return first;
}
