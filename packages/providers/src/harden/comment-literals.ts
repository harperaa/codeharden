/**
 * CodeHarden: a string literal in an interpreter's script that opens a block comment (the text
 * `/** Resolve a share token.`, or `/* TODO`) is text, not a file the script reads (#223). Agents
 * edit source files with short scripts (`s.replace("/** Old.", "/** New.")`), and such a literal
 * was read as the path `/**…`, a wildcard from the root that reaches CodeDen's home, so the
 * script asked at every level, Full included.
 *
 * Only a comment's opening is left out: a slash, one or more stars, then a space, a tab or a line
 * break. That is never a file outside the folder it names: an interpreter opens it as the one
 * name `** Resolve…` in the root folder, and a shell, Python, Node.js and git read a `**` that
 * isn't a whole folder name like `*`, inside one folder. A literal `/**`, `/**` + `/x` or
 * `/*` + `/.codeden` has no white space after the stars and is still read as a path, and so is
 * every other literal.
 */

/** A block comment's opening at the start of the text: a slash and stars, then white space. */
const COMMENT_OPENING = /^\/\*+\s/;

/** True when `text`, a string literal's text, opens a block comment and is not a path. */
export function hardenIsCommentText(text: string): boolean {
  return COMMENT_OPENING.test(text);
}
