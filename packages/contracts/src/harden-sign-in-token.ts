/**
 * Reading a provider credential for sandboxes out of text: a terminal's output (the token
 * `claude setup-token` prints in the page's "Make one…" terminal) or what a person pasted into a
 * credential field. Both remove the terminal's control sequences the same way and hold the
 * result to the same shape (`tokenProblem`), so a token copied by hand from any terminal ends up
 * exactly like the captured one.
 *
 * Why it is needed: the CLI draws its screen with a layout engine that breaks a line longer than
 * the terminal is wide with a real line break (a hard wrap at the terminal's width), so the long
 * token arrives as two or three lines. Copying it from a terminal then copies the line break as
 * well, which a one-line field turns into a space, and a token with a space in it doesn't work.
 *
 * Nothing here logs, throws or keeps anything: every function is pure, and a result that isn't a
 * token says why without quoting any of the text it read.
 */

/** What a credential of one sign-in option looks like (`HardenSignInOption.shape`). */
export interface HardenSecretShape {
  /**
   * What every value starts with, where the provider documents it (`sk-ant-oat` for a
   * `claude setup-token` token). With it, a value can be read out of surrounding text.
   */
  prefix?: string;
}

/** The characters a token or key of the providers below is made of (base64url). */
const TOKEN_CHAR = "A-Za-z0-9_-";
const TOKEN_RUN = new RegExp(`[${TOKEN_CHAR}]+`, "g");
const WHOLE_RUN = new RegExp(`^[${TOKEN_CHAR}]+$`);

/**
 * The bounds of a value read by its prefix. The providers don't document a length (reports of
 * real `setup-token` tokens range from 79 to 108 characters), so these only rule out what can't
 * be one: a prefix with a few characters after it, or a run of several lines joined together.
 */
export const HARDEN_TOKEN_MIN_LENGTH = 40;
export const HARDEN_TOKEN_MAX_LENGTH = 512;

// biome-ignore lint/suspicious/noControlCharactersInRegex: terminal control sequences start with ESC
const OSC = /\u001b\][^\u0007\u001b]*(?:\u0007|\u001b\\)?/g;
// biome-ignore lint/suspicious/noControlCharactersInRegex: terminal control sequences start with ESC
const DCS = /\u001b[P^_X][^\u001b]*(?:\u001b\\)?/g;
// biome-ignore lint/suspicious/noControlCharactersInRegex: terminal control sequences start with ESC
const CSI = /(?:\u001b\[|\u009b)[0-?]*[ -/]*([@-~])/g;
// biome-ignore lint/suspicious/noControlCharactersInRegex: terminal control sequences start with ESC
const CHARSET = /\u001b[()*+\-./][ -~]/g;
// biome-ignore lint/suspicious/noControlCharactersInRegex: terminal control sequences start with ESC
const SHORT_ESC = /\u001b[ -~]?/g;
// biome-ignore lint/suspicious/noControlCharactersInRegex: the control characters left over are dropped
const CONTROL = /[\u0000-\u0008\u000b-\u001f\u007f-\u009f]/g;

/** Cursor moves that put the following text on another line (or redraw from its start). */
const MOVES_LINE = new Set(["A", "B", "E", "F", "G", "H", "f", "d", "J", "S", "T"]);

/**
 * A terminal's output as plain lines: colour and other control sequences removed, a cursor move
 * to another line (a screen redraw) read as a line break, a move to the right as a space, and
 * carriage returns as line breaks: any run of them before a line feed is one line break (a
 * terminal's line discipline turns a program's CRLF into CR CR LF), and one alone is a break too.
 */
export function stripTerminalControls(text: string): string {
  return text
    .replace(OSC, "")
    .replace(DCS, "")
    .replace(CSI, (_seq, final: string) =>
      MOVES_LINE.has(final) ? "\n" : final === "C" ? " " : "",
    )
    .replace(CHARSET, "")
    .replace(SHORT_ESC, "")
    .replace(/\r+\n?/g, "\n")
    .replace(CONTROL, "");
}

/** A line without the spaces, tabs and box-drawing characters around what it says. */
function bare(line: string): string {
  return line.replace(/^[\s─-╿|]+|[\s─-╿|]+$/g, "");
}

/**
 * What `readTokenFromText` found. `invalid` says why, never what it read. `settled` is false
 * while more of the token may still come: nothing that can't continue it follows it yet (it runs
 * to the end of the text, or only a line break or an unfinished line follows). A terminal's
 * output arrives in pieces, so a reader of live output waits for a settled answer.
 */
export type HardenTokenRead =
  | { kind: "found"; value: string; settled: boolean }
  | { kind: "none" }
  | { kind: "invalid"; reason: "length"; settled: boolean };

/**
 * The last token with the shape's prefix in `text`, joined across the lines it was wrapped
 * over. A token starts where a run of token characters starts with the prefix (so text that
 * merely contains the prefix in a longer word doesn't count). When it runs to the end of its
 * line, each following line that is nothing but token characters (once spaces and box-drawing
 * characters around it are removed) is its continuation; a blank line, or a line with any other
 * character, ends it. A prefix broken over a line end is joined the same way. Only the last
 * token decides: if it is impossibly short or long, the answer is `invalid`, never an earlier one.
 */
export function readTokenFromText(text: string, shape: HardenSecretShape): HardenTokenRead {
  const prefix = shape.prefix;
  if (!prefix) return { kind: "none" };
  const lines = stripTerminalControls(text).split("\n").map(bare);
  let last: string | undefined;
  let settled = false;
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i] ?? "";
    for (const match of line.matchAll(TOKEN_RUN)) {
      let run = match[0];
      const atEnd = (match.index ?? 0) + run.length === line.length;
      const begins = run.startsWith(prefix) || (atEnd && run.length >= 3 && prefix.startsWith(run));
      if (!begins) continue;
      // Another character on its own line ends it for good.
      let ended = !atEnd;
      if (atEnd) {
        let next = i + 1;
        for (; next < lines.length && WHOLE_RUN.test(lines[next] ?? ""); next++) run += lines[next];
        // Ended by a whole line after it, or by a line with a character no token has.
        ended = next < lines.length - 1 || (next < lines.length && (lines[next] ?? "") !== "");
      }
      if (run.startsWith(prefix)) {
        last = run;
        settled = ended;
      }
    }
  }
  if (last === undefined) return { kind: "none" };
  if (tokenProblem(last, shape)) return { kind: "invalid", reason: "length", settled };
  return { kind: "found", value: last, settled };
}

/**
 * Why a value doesn't look like one of its shape (only a shape with a prefix can tell): it
 * doesn't start with the prefix, has a character no token has, or can't be that long or short.
 */
export type HardenTokenProblem = "prefix" | "characters" | "length";

/** What is wrong with `value` as a token of `shape`; null when nothing is, or it can't tell. */
export function tokenProblem(value: string, shape: HardenSecretShape): HardenTokenProblem | null {
  if (!shape.prefix) return null;
  if (!value.startsWith(shape.prefix)) return "prefix";
  if (!WHOLE_RUN.test(value)) return "characters";
  if (value.length < HARDEN_TOKEN_MIN_LENGTH || value.length > HARDEN_TOKEN_MAX_LENGTH) {
    return "length";
  }
  return null;
}

/** What tidying a pasted value did: nothing, or removed spaces and line breaks. */
export type HardenPasteChange = "none" | "whitespace";

/**
 * A credential as pasted into a one-line field, tidied: control sequences and every space, tab
 * and line break removed (none of the providers' tokens or keys has one inside). A browser's
 * one-line field never keeps a line break: it drops it or, pasted, turns it into a space, so a
 * token copied over two lines arrives as two parts with a space between, and only removing the
 * spaces joins it. Words copied along with the token are not cut away (that would be a guess):
 * `problem` says the result doesn't look like a token, for the page to say so. Surrounding spaces
 * alone count as no change (the field always trimmed them).
 */
export function tidyPastedSecret(
  raw: string,
  shape: HardenSecretShape,
): { value: string; change: HardenPasteChange; problem: HardenTokenProblem | null } {
  const value = stripTerminalControls(raw).replace(/\s+/g, "");
  const problem = value ? tokenProblem(value, shape) : null;
  return { value, change: value === raw.trim() ? "none" : "whitespace", problem };
}
