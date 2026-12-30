import type { Box } from "./math";

/** The little DOM work the world's parts share. */

export function make<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  className: string,
  attributes: Record<string, string> = {},
): HTMLElementTagNameMap[K] {
  const element = document.createElement(tag);
  element.className = className;
  for (const [name, value] of Object.entries(attributes)) element.setAttribute(name, value);
  return element;
}

/** A rectangle of the page in the world's own pixels. */
export function within(root: HTMLElement, rect: DOMRect): Box {
  const origin = root.getBoundingClientRect();
  return {
    left: rect.left - origin.left,
    right: rect.right - origin.left,
    top: rect.top - origin.top,
    bottom: rect.bottom - origin.top,
  };
}
export const boxOf = (root: HTMLElement, element: Element) =>
  within(root, element.getBoundingClientRect());

/** Remembers something small in this browser; does nothing where storage is off. */
export const memory = {
  get(key: string): string | null {
    try {
      return localStorage.getItem(key);
    } catch {
      return null;
    }
  },
  set(key: string, value: string): void {
    try {
      localStorage.setItem(key, value);
    } catch {
      // Private mode or no room left: it is only a preference.
    }
  },
};
