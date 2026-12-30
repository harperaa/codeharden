/**
 * Markdown in which nothing is HTML: what looks like a tag is shown as it was written. An agent's
 * words can't make a box to tick, or something to unfold, that would pass for the app's own.
 *
 * In code a `<` has to stay as it is, so code is told apart here, line by line. Only what is code
 * beyond doubt counts as that; in doubt it is escaped, which at worst shows an `&lt;` in some code.
 */
export function withoutHtml(markdown: string): string {
  const lines = markdown.replace(/\r\n?/g, "\n").split("\n");
  const shown: string[] = [];
  let block: string[] = [];
  const finish = () => {
    shown.push(...escaped(block));
    block = [];
  };
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i] ?? "";
    const end = endOfFence(lines, i);
    if (end !== null) {
      finish();
      shown.push(...lines.slice(i, end + 1));
      i = end;
    } else if (line.trim()) block.push(line);
    else {
      finish();
      shown.push(line);
    }
  }
  finish();
  return shown.join("\n");
}

/** The last line of the fenced code that begins here; null when none does, or it isn't certain. */
function endOfFence(lines: string[], from: number): number | null {
  const [, indent = "", run = ""] = /^( *)(`{3,}|~{3,})[^`]*$/.exec(lines[from] ?? "") ?? [];
  if (!run) return null;
  // At the margin nothing is around it, and it goes on to the end when it isn't closed.
  if (!indent) {
    const closing = new RegExp(`^ {0,3}${run}${run[0]}*[ \\t]*$`);
    const end = lines.findIndex((line, i) => i > from && closing.test(line));
    return end < 0 ? lines.length - 1 : end;
  }
  // Inside a list it ends with the item, and set in further it may only be a line of the text.
  if (run[0] !== "`") return null;
  for (let i = from + 1; i < lines.length; i++) {
    const line = lines[i] ?? "";
    if (line.trimEnd() === indent + run) return i;
    if ((line.trim() && !line.startsWith(indent)) || line.includes("```")) return null;
  }
  return null;
}

/** Code inside a line. A `|` could be the edge of a table's cell, and a `\` no code at all. */
const CODE = /(?<![\\`])(`+)(?!`)(?:[^\n|\\]*?[^`\n|\\])\1(?!`)/g;

/** A paragraph's lines. One stray mark could make code of the rest, so then none of it counts. */
function escaped(block: string[]): string[] {
  const isCertain = block.every((line) => !line.replace(CODE, "").includes("`"));
  return block.map((line) => {
    if (!isCertain) return asText(line);
    let from = 0;
    let result = "";
    for (const match of line.matchAll(CODE)) {
      result += asText(line.slice(from, match.index)) + match[0];
      from = match.index + match[0].length;
    }
    return result + asText(line.slice(from));
  });
}

const asText = (words: string): string =>
  words
    .replace(/!\[([^\]]*)\]\(/g, (_, alt: string) => `[${alt || "Image"}](`)
    // An address in brackets is a link without them too, and a list of tasks has no boxes here.
    .replace(/<(https?:\/\/[^\s<>]+)>/gi, "$1")
    .replace(/^([ \t>]*(?:[-*+]|\d+[.)])[ \t]+)\[([ xX])\](?=\s)/, (_, start: string, done) =>
      done === " " ? `${start}☐` : `${start}☑`,
    )
    .replaceAll("<", "&lt;");
