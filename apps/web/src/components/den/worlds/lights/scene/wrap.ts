/** Splits text the way a reader counts characters: an emoji is one, however it is stored. */
const segmenter = new Intl.Segmenter(undefined, { granularity: "grapheme" });
export const graphemes = (text: string): string[] =>
  Array.from(segmenter.segment(text), (s) => s.segment);

/** Breaks a word that is longer than a whole line, as German ones can be. */
function pieces(word: string, room: number, measure: (text: string) => number): string[] {
  if (measure(word) <= room) return [word];
  const parts: string[] = [];
  let part = "";
  for (const g of graphemes(word)) {
    if (part && measure(`${part}${g}-`) > room) {
      parts.push(`${part}-`);
      part = g;
    } else part += g;
  }
  return part ? [...parts, part] : parts;
}

/** Sets text in at most `max` lines of `room` pixels; what doesn't fit ends in an ellipsis. */
export function wrap(
  text: string,
  room: number,
  measure: (text: string) => number,
  max: number,
): string[] {
  const lines: string[] = [];
  let line = "";
  const words = text.trim().split(/\s+/);
  for (const part of words.flatMap((word) => pieces(word, room, measure))) {
    const longer = line ? `${line} ${part}` : part;
    if (line && measure(longer) > room) {
      lines.push(line);
      line = part;
    } else line = longer;
  }
  if (line) lines.push(line);
  if (lines.length <= max) return lines;
  let last = graphemes(lines[max - 1] ?? "");
  while (last.length && measure(`${last.join("").trimEnd()}…`) > room) last = last.slice(0, -1);
  return [...lines.slice(0, max - 1), `${last.join("").trimEnd()}…`];
}
