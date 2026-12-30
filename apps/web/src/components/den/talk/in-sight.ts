/**
 * Whether something can be read right now inside what scrolls around it: at least half of it, or
 * half of the view when it is taller. A question that has scrolled away can't be answered by typing.
 */
export function isInSight(element: Element, view: Element): boolean {
  const { top, bottom, height } = element.getBoundingClientRect();
  const around = view.getBoundingClientRect();
  const shown = Math.min(bottom, around.bottom) - Math.max(top, around.top);
  return height > 0 && shown >= Math.min(height, around.height) / 2;
}
