/**
 * CodeHarden: a string literal in an interpreter's script that opens a block comment (the text
 * `/** Resolve a share token.`, or `/* TODO`) is text, not a file the script reads (#223). Agents
 * edit source files with short scripts (`s.replace("/** Old.", "/** New.")`), and such a literal
 * was read as the path `/**…`, a wildcard from the root that reaches CodeDen's home, so the
 * script asked at every level, Full included.
 *
 * Only a comment's opening followed by plain words is left out: a slash, one or more stars, white
 * space, then text with no other `/` or `\` (a closing star and slash at the very end aside).
 * That is never a file outside the folder it names: an interpreter opens it as the one name
 * `** Resolve…` in the root folder, and a shell, Python, Node.js and git read a `**` that isn't a
 * whole folder name like `*`, inside one folder. A literal whose words hold a path (an opening, a
 * space, then `/Users/…`, which a script could cut off and use) is still read as a path, and so
 * are `/**`, `/**` + `/x`, `/*` + `/.codeden` and every other literal.
 */

/** A block comment's opening at the start of the text: a slash and stars, then white space. */
const COMMENT_OPENING = /^\/\*+\s/;
/** The comment's closing star and slash at the very end, with white space before or after. */
const COMMENT_CLOSING = /\s*\*+\/\s*$/;

/** True when `text`, a string literal's text, opens a block comment and is not a path. */
export function hardenIsCommentText(text: string): boolean {
  const opening = COMMENT_OPENING.exec(text);
  if (!opening) return false;
  const words = text.slice(opening[0].length).replace(COMMENT_CLOSING, "");
  return !/[\\/]/.test(words);
}
