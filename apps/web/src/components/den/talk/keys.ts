/** Safari ends a composition before the key that ended it, and then only its old code tells. */
const COMPOSING = 229;

/** Whether the key belongs to an input method that is still putting a word together. */
export const isComposing = (event: KeyboardEvent): boolean =>
  event.isComposing || event.keyCode === COMPOSING;

/** Whether it is a key held down on something in `world` that it has already pressed. */
export function isPressAgain({ repeat, key, target }: KeyboardEvent, world: Element | null) {
  if (!repeat || key !== "Enter" || !(target instanceof Element)) return false;
  return !!world?.contains(target) && target.closest("button, a, summary") !== null;
}

/** The share of the view the space bar moves by: a line or two stay to go on from. */
const PAGE = 0.86;

/** The space bar goes on reading; with Shift, back. */
export function readOn(element: HTMLElement | null, { shiftKey }: KeyboardEvent): void {
  if (!element) return;
  const isStill = element.closest<HTMLElement>("[data-world]")?.dataset.motion === "reduced";
  const top = element.clientHeight * PAGE * (shiftKey ? -1 : 1);
  element.scrollBy({ top, behavior: isStill ? "instant" : "smooth" });
}

/** The first of them that has more to read than it shows. */
export const scrollable = (...elements: (HTMLElement | null | undefined)[]): HTMLElement | null =>
  elements.find((element) => element && element.scrollHeight > element.clientHeight + 4) ?? null;
