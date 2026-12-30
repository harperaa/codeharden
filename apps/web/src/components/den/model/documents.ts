/**
 * A text of its own inside a reply: a draft, a plan or a file that the agent put in a fence, or some
 * code. It isn't something said, so the worlds show it as a block that opens and closes
 * (`talk/document-card.tsx`), at the place that `DOCUMENT` holds in the message's text.
 */
export interface DenDocument {
  kind: "document" | "code";
  /** The heading it begins with, or the language of the code; empty when it has neither. */
  title: string;
  /** Markdown, without the heading that is its title; or the code. */
  text: string;
  /** All of it as it was written, for copying. */
  source: string;
  /** False while the agent is still writing it. */
  isComplete: boolean;
}

/** Stands in a message's text for the next of its documents, always on a line of its own. */
export const DOCUMENT = "\uFFFC";

const FENCE = /^([ \t]*)(`{3,}|~{3,})[ \t]*([^\s`]*)[^`]*$/;
/** The beginning of a line that may still become a fence. */
const MAYBE_FENCE = /^[ \t]*(?:`{1,2}|~{1,2}|`{3,}[^`]*|~{3,}.*)$/;
const IS_MARKDOWN = /^(?:markdown|md|mdx)$/i;
/** Without a language it is a document when it begins with a heading and an empty line. */
const LOOKS_LIKE_DOCUMENT = /^\s*#{1,2} [^\n]+\n[ \t]*\n/;
const HEADING = /^\s*#{1,2}[ \t]+([^\n]+?)[ \t]*#*[ \t]*(?:\n|$)/;

interface Open {
  indent: string;
  marks: string;
  language: string;
  lines: string[];
  /** The fence of a code example inside a Markdown document, which has to close first. */
  inner: string | null;
}

/** Takes the documents out of a reply. `rest` has `DOCUMENT` where each of them was. */
export function takeDocuments(
  markdown: string,
  isWriting = false,
): { rest: string; documents: DenDocument[] } {
  const lines = markdown.replace(/\r\n?/g, "\n").replaceAll(DOCUMENT, "").split("\n");
  if (isWriting && MAYBE_FENCE.test(lines.at(-1) ?? "")) lines.pop();
  const rest: string[] = [];
  const documents: DenDocument[] = [];
  let open: Open | null = null;
  const finish = ({ language, lines }: Open, isComplete: boolean) => {
    const document = documentOf(language, lines.join("\n"), isComplete);
    if (isComplete && !document.source) return;
    documents.push(document);
    rest.push("", DOCUMENT, "");
  };
  for (const line of lines) {
    const [, indent = "", marks = "", language = ""] = FENCE.exec(line) ?? [];
    if (!open) {
      if (marks) open = { indent, marks, language, lines: [], inner: null };
      else rest.push(line);
      continue;
    }
    const around: string = open.inner ?? open.marks;
    const isEnd = !language && marks[0] === around[0] && marks.length >= around.length;
    if (isEnd && !open.inner) {
      finish(open, true);
      open = null;
      continue;
    }
    if (isEnd) open.inner = null;
    else if (marks && language && !open.inner && IS_MARKDOWN.test(open.language))
      open.inner = marks;
    open.lines.push(line.startsWith(open.indent) ? line.slice(open.indent.length) : line);
  }
  // A fence that is never closed goes on to the end.
  if (open) finish(open, !isWriting);
  return { rest: rest.join("\n"), documents };
}

function documentOf(language: string, written: string, isComplete: boolean): DenDocument {
  const source = written.replace(/^\n+|\s+$/g, "");
  if (!IS_MARKDOWN.test(language) && (language || !LOOKS_LIKE_DOCUMENT.test(written)))
    return { kind: "code", title: language, text: source, source, isComplete };
  const heading = HEADING.exec(source);
  const title = (heading?.[1] ?? "").replace(/\*\*|__|`/g, "");
  const text = heading ? source.slice(heading[0].length).replace(/^\n+/, "") : source;
  return { kind: "document", title, text, source, isComplete };
}

/** Whether they show the same. */
export const sameDocuments = (
  a: readonly DenDocument[] = [],
  b: readonly DenDocument[] = [],
): boolean =>
  a.length === b.length &&
  a.every((one, i) => one.source === b[i]?.source && one.isComplete === b[i]?.isComplete);

/** All the words of a message, with those of its documents where they stand. */
export function wholeText({
  text,
  documents = [],
}: {
  text: string;
  documents?: readonly DenDocument[];
}): string {
  let next = 0;
  return text.replaceAll(DOCUMENT, () => documents[next++]?.source ?? "");
}
