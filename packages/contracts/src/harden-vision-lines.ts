/**
 * CodeHarden: the text of a vision file's `##` or `###` heading, read in one pass.
 *
 * It gives what upstream's pattern `/^#{2,3}\s+(.+?)\s*#*\s*$/` captures: the heading without the
 * spaces around it and without closing `#`s, or null for a line that isn't such a heading.
 */
export function hardenHeadingText(line: string): string | null {
  const marks = /^#{2,3}(?=\s)/.exec(line)?.[0].length;
  if (marks === undefined) return null;
  const start = marks + (line.length - marks - line.slice(marks).trimStart().length);
  // Only spaces after the marks: the last one that isn't a line break is the text, after another.
  if (start === line.length) {
    for (let i = line.length - 1; i > marks; i--)
      if (isInLine(line.charAt(i))) return line.charAt(i);
    return null;
  }
  let end = line.trimEnd().length;
  while (end > start && line.charAt(end - 1) === "#") end--;
  end = Math.max(line.slice(0, end).trimEnd().length, start + 1);
  const text = line.slice(start, end);
  return isInLine(text) ? text : null;
}

/** Whether a pattern's `.` matches all of it: no line break of any kind. */
const isInLine = (text: string) => !/[\n\r\u2028\u2029]/.test(text);
