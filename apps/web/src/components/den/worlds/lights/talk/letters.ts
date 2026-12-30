import { graphemes } from "../scene/wrap";

/** One letter and the middle of where it stands on the page, in CSS pixels from the world's corner. */
export interface Letter {
  text: string;
  x: number;
  y: number;
}
export interface LetterStyle {
  size: number;
  weight: string;
}

/** Where every letter inside `element` stands, in reading order; spaces are left out. */
export function readLetters(
  element: HTMLElement,
  root: HTMLElement,
  max: number,
): { letters: Letter[]; style: LetterStyle } {
  const corner = root.getBoundingClientRect();
  // A picture of the Den is shown smaller than it is laid out.
  const shown = corner.width / root.clientWidth || 1;
  const { fontSize, fontWeight } = getComputedStyle(element);
  const letters: Letter[] = [];
  const range = document.createRange();
  const walker = document.createTreeWalker(element, NodeFilter.SHOW_TEXT);
  for (let node = walker.nextNode(); node && letters.length < max; node = walker.nextNode()) {
    let at = 0;
    for (const text of graphemes(node.nodeValue ?? "")) {
      range.setStart(node, at);
      at += text.length;
      range.setEnd(node, at);
      if (!text.trim() || letters.length === max) continue;
      const box = range.getBoundingClientRect();
      if (box.width)
        letters.push({
          text,
          x: (box.left + box.width / 2 - corner.left) / shown,
          y: (box.top + box.height / 2 - corner.top) / shown,
        });
    }
  }
  return { letters, style: { size: Number.parseFloat(fontSize), weight: fontWeight } };
}
