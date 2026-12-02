import { mostSevere, type RiskAssessment } from "./assessment";

/**
 * Reading command text in time that grows with its length, not faster (§11.2). The classifier
 * runs in the runner's process, so a command it takes long to judge holds up every session on
 * that runner. This module is CodeHarden's: upstream's modules call it in a few places, kept
 * small so upstream's own change replaces each cleanly.
 */

/**
 * The longest command the classifier reads, in characters. A longer one isn't read at all and
 * asks (`TOO_LONG`): the checks that are left read each character more than once.
 */
export const MAX_COMMAND_CHARS = 32_768;

/** The verdict on a command longer than `MAX_COMMAND_CHARS`: every level asks. */
export const TOO_LONG: RiskAssessment = {
  risky: true,
  action: "outside_worktree",
  reason: "Runs a command too long to check",
  always: true,
};

/** A quoted string found in code: where its opening quote is, and the text between the quotes. */
export interface QuotedSpan {
  index: number;
  body: string;
}

/** What `\\.` does not match in a regular expression without the `s` flag. */
const LINE_END = new Set(["\n", "\r", "\u2028", "\u2029"]);

/**
 * The quoted strings of `code`, in order, for the quote characters in `quotes`: from a quote to
 * the next one of its kind that no backslash escapes. A backslash takes the character after it,
 * which may not be a line end. With `oneLine` (the default) a string also ends, unfinished, at a
 * line break. An unfinished string is not one, and reading goes on right after its opening quote.
 *
 * It finds what `/(["'`])((?:\\.|(?!\1)[^\\\n\r])*)\1/g` finds (and without `oneLine`, with
 * only a backtick in `quotes`, what `/`((?:\\.|[^`\\])*)`/g` finds), but reads each character a
 * fixed number of times. A regular expression starts over from every quote of an unfinished
 * string, which takes time with the square of the text's length. Here an unfinished string is
 * remembered: every later quote of its kind before the place it broke off is one it escaped, and
 * reading on from there would break off at the same place.
 *
 * `work`, for tests: counts the characters looked at, so a test can check the count grows with
 * the length of the text and not with its square, without timing anything.
 */
export function quotedSpans(
  code: string,
  quotes: string,
  oneLine = true,
  work?: { reads: number },
): QuotedSpan[] {
  const out: QuotedSpan[] = [];
  /** By quote character: no string of that kind starts before this index. */
  const brokeAt = new Map<string, number>();
  let i = 0;
  while (i < code.length) {
    const quote = code[i] as string;
    if (work) work.reads += 1;
    if (!quotes.includes(quote) || i < (brokeAt.get(quote) ?? 0)) {
      i += 1;
      continue;
    }
    let j = i + 1;
    let closed = false;
    while (j < code.length) {
      const ch = code[j] as string;
      if (work) work.reads += 1;
      if (ch === quote) {
        closed = true;
        break;
      }
      if (ch === "\\") {
        const next = code[j + 1];
        if (next === undefined || LINE_END.has(next)) break;
        j += 2;
      } else if (oneLine && (ch === "\n" || ch === "\r")) break;
      else j += 1;
    }
    if (closed) {
      out.push({ index: i, body: code.slice(i + 1, j) });
      i = j + 1;
    } else {
      brokeAt.set(quote, j);
      i += 1;
    }
  }
  return out;
}

/**
 * True when some match of `head` is followed by a match of `tail` that starts at or after the
 * head's end, with no `stop` character in between: what `head[^stop]*tail` tests, for two patterns
 * that each read their own text once. Written as one pattern, every `head` in the text reads on
 * to the next `stop`, which takes time with the square of the text's length when there is none.
 * Both patterns need the `g` flag. `accept`: a test a match of `tail` must also pass.
 */
export function followedBy(
  text: string,
  head: RegExp,
  tail: RegExp,
  stop: string,
  accept: (match: RegExpMatchArray) => boolean = () => true,
): boolean {
  const tails = [...text.matchAll(tail)].filter(accept).map((m) => m.index);
  let k = 0;
  /** The first `stop` at or after the latest head's end; -1 for none. */
  let stopAt = -2;
  for (const match of text.matchAll(head)) {
    const from = match.index + match[0].length;
    while (k < tails.length && (tails[k] as number) < from) k += 1;
    if (k === tails.length) return false;
    if (stopAt !== -1 && stopAt < from) stopAt = text.indexOf(stop, from);
    if (stopAt === -1 || stopAt > (tails[k] as number)) return true;
  }
  return false;
}

/**
 * The most script text read for one command, in characters, over every way it is read (each
 * escape reading, each reading of its variables, each script it hands to a shell). A command
 * that nests scripts can be read many times over; past this it isn't read further and asks.
 */
export const MAX_WORK_CHARS = 2_000_000;

/** The verdict on a command that takes too much reading, or nests deeper than can be followed. */
export const TOO_INVOLVED: RiskAssessment = {
  risky: true,
  action: "outside_worktree",
  reason: "Runs a command too involved to check",
  always: true,
};

/**
 * The longest path (or pattern) a file tool's judgement reads (`judgedFile`), in characters; a
 * longer one asks (`PATH_TOO_LONG`). Windows' own limit for a path is 32,767.
 */
export const MAX_PATH_CHARS = MAX_COMMAND_CHARS;

/** A verdict with the weight of CodeDen's own files: every level asks, read-only sessions refuse. */
export const homeAsk = (reason: string): RiskAssessment => ({
  risky: true,
  action: "outside_worktree",
  reason,
  codeden: true,
});

/** The verdict on a file tool's path longer than `MAX_PATH_CHARS`. */
export const PATH_TOO_LONG = homeAsk("Names a path too long to check");

/** The verdict on a file tool's path that takes too much reading, or that couldn't be read. */
export const PATH_TOO_INVOLVED = homeAsk("Names a path too involved to check");

/**
 * The verdict on a command cut short after an extra reading found the app's home in it: its
 * verdict on the home's files may have been lost with the rest of the reading, so it keeps that
 * weight.
 */
export const TOO_INVOLVED_HOME = homeAsk(
  "Runs a command too involved to check, which reaches CodeDen's own files",
);

/**
 * What the extra readings of `../harden/` (folded names, Windows forms, links on disk, moved
 * folders, and inside a prod preview the second home) may cost in one judgement, besides the
 * reading they add to: `MIN_EXTRA_WORK` units, and more for each character and each word judged
 * (`EXTRA_WORK_PER_CHAR`, `EXTRA_WORK_PER_WORD`), as the reading itself takes time with its words.
 * A unit is about a character of a path compared once; a look on disk counts more. Past it the
 * extra readings stop and the judgement asks (`EXTRA_TOO_INVOLVED`), keeping any more severe
 * verdict found before.
 */
export const MIN_EXTRA_WORK = 65_536;
export const EXTRA_WORK_PER_CHAR = 32;
export const EXTRA_WORK_PER_WORD = 640;

/** What the extra readings of a judgement of `text` may cost (see `MIN_EXTRA_WORK`). */
export function extraWorkLimit(text: string): number {
  const words = text.match(/\S+/g)?.length ?? 0;
  return MIN_EXTRA_WORK + EXTRA_WORK_PER_CHAR * text.length + EXTRA_WORK_PER_WORD * words;
}

/** The verdict on a command whose extra readings would take more than a judgement gives them. */
export const EXTRA_TOO_INVOLVED: RiskAssessment = {
  risky: true,
  action: "outside_worktree",
  reason:
    "Runs a command too involved to check: comparing its paths the way the file system names them takes more work than a check is given",
  always: true,
};

class WorkLimit extends Error {}
class ExtraLimit extends Error {}
let spent = 0;
/** The extra readings' work in the judgement (`spendExtra`), its limit, and whether it ran out. */
let extraSpent = 0;
let extraLimit = Number.POSITIVE_INFINITY;
let extraOut = false;
/** The judgement is a file tool's (`judgedFile`), not a command's. */
let fileTool = false;
/** Extra readings running now, and whether one counted work against the work limit (`spend`). */
let inExtra = 0;
let extraWork = false;
let depth = 0;
let judgement = 0;
/** The judgement stopped before it was finished: the work limit, or too deep. */
let cutShort = false;
/** The judgement is being read again without the extra readings (`bounded`). */
let plain = false;
/** A judgement collects what the extra readings add (`bounded` for a command, `judgedFile`). */
let collecting = false;
/** The verdict of the moved-folder reading when it gave up on a command with too many folders. */
let gaveUp: RiskAssessment | undefined;
/** An extra reading found the app's home. */
let matched = false;
/** Why an extra reading couldn't be finished, the first time one couldn't. */
let unfinished: string | undefined;

/**
 * True while a command is read again without the extra readings of `../harden/` that compare the
 * app's home as the file system does (`bounded`): they return nothing then.
 */
export function plainReading(): boolean {
  return plain;
}

/**
 * Called by the moved-folder reading when it gives up on a command (too many folders): the
 * command's verdict is then at least `verdict`, after every other reading had its say. False
 * when no judgement collects it (the caller then asks itself).
 */
export function extraReadingGaveUp(verdict: RiskAssessment = TOO_INVOLVED): boolean {
  if (!collecting || depth === 0) return false;
  gaveUp ??= verdict;
  return true;
}

/**
 * Count `units` of the extra readings' work (`EXTRA_WORK_PER_CHAR`). Past the judgement's limit
 * the reading that spends it stops (`extraReading` returns its `none`), and so does every extra
 * reading after it in the judgement; the judgement then asks (`EXTRA_TOO_INVOLVED`). Outside a
 * judgement that collects what they add, there is no limit (the work limit still holds).
 */
export function spendExtra(units: number): void {
  extraSpent += units;
  if (extraSpent > extraLimit) {
    extraOut = true;
    throw new ExtraLimit();
  }
}

/** The extra readings' work counted in the latest judgement (`spendExtra`). For tests. */
export function extraWorkSpent(): number {
  return extraSpent;
}

/** True once the judgement's extra readings used up what they are given (`spendExtra`). */
export function extraWorkOut(): boolean {
  return extraOut && depth > 0;
}

/** Called by an extra reading that finds the app's home (`bounded`). */
export function extraReadingMatched(): void {
  if (collecting) matched = true;
}

/**
 * Called by an extra reading that can't be finished: the judgement then asks with the weight of
 * CodeDen's own files and `reason`. False when no judgement collects it (the caller then asks
 * itself, by finding the home).
 */
export function extraReadingUnfinished(reason: string): boolean {
  if (!collecting || depth === 0) return false;
  unfinished ??= reason;
  return true;
}

/**
 * `run`, one of the extra readings of `../harden/`, with any error it throws turned into
 * `onError()`: so a reading that fails asks, and never ends the judgement with an error. Within a
 * judgement the work limit still stops it (`bounded`, `judgedFile`), and once the extra readings'
 * own limit is used up (`spendExtra`) it returns `none`, what it returns when it finds nothing;
 * outside a judgement it has a work limit of its own.
 */
export function extraReading<T>(run: () => T, onError: () => T, none: T): T {
  if (depth > 0) {
    if (extraOut) return none;
    inExtra += 1;
    try {
      return run();
    } catch (error) {
      if (error instanceof WorkLimit) throw error;
      return error instanceof ExtraLimit ? none : onError();
    } finally {
      inExtra -= 1;
    }
  }
  spent = 0;
  judgement += 1;
  depth += 1;
  try {
    return run();
  } catch {
    return onError();
  } finally {
    depth -= 1;
  }
}

/**
 * The judgement being made now (`bounded`, `judgedFile`, or an extra reading outside them), a
 * number no other judgement has; undefined outside one. What a check finds on disk is kept for
 * one judgement at most (`../harden/file-system-names`).
 */
export function currentJudgement(): number | undefined {
  return depth > 0 ? judgement : undefined;
}

/**
 * The work counted (`spend`) since the latest judgement started, in characters. For tests, which
 * check that a command's work stays within a budget without timing anything.
 */
export function workSpent(): number {
  return spent;
}

/** Count `chars` of script text as read for the command being judged (`bounded`). */
export function spend(chars: number): void {
  spent += chars;
  if (inExtra > 0) extraWork = true;
  if (depth > 0 && spent > MAX_WORK_CHARS) {
    cutShort = true;
    throw new WorkLimit();
  }
}

/** Starts a judgement; `text`: what it judges, which sets its extra readings' limit. */
function start(collect: boolean, text: string, file = false): void {
  spent = 0;
  judgement += 1;
  cutShort = false;
  gaveUp = undefined;
  matched = false;
  unfinished = undefined;
  collecting = collect;
  fileTool = file;
  inExtra = 0;
  extraWork = false;
  extraSpent = 0;
  extraOut = false;
  extraLimit = collect ? extraWorkLimit(text) : Number.POSITIVE_INFINITY;
}

/** Ends a judgement: nothing it collected or limited stays for what runs outside one. */
function end(): void {
  collecting = false;
  extraLimit = Number.POSITIVE_INFINITY;
}

/** What the extra readings add to the judgement's verdict. */
function added(): RiskAssessment[] {
  const out: RiskAssessment[] = [];
  if (gaveUp) out.push(gaveUp);
  if (extraOut) out.push(fileTool ? PATH_TOO_INVOLVED : EXTRA_TOO_INVOLVED);
  if (unfinished !== undefined) out.push(homeAsk(unfinished));
  return out;
}

/**
 * Run one judgement of a command within the work limit: `otherwise` when it reads more than
 * `MAX_WORK_CHARS`, or nests so deep that the reader runs out of stack. Any other error is the
 * caller's, as before.
 *
 * For a command's verdict (`otherwise` is `TOO_INVOLVED`), what the extra readings add counts
 * too: `TOO_INVOLVED` when one gave up, and an ask with the home's weight when one couldn't be
 * finished. One that was cut short is read once more without the extra readings
 * (`plainReading`), with the work limit afresh, and the more severe of the two is the verdict:
 * the extra readings' own work never hides what the reading without them finds (a path in the
 * app's home weighs more than `TOO_INVOLVED`). When an extra reading had found the home before
 * the judgement was cut short, the verdict keeps the home's weight too (`TOO_INVOLVED_HOME`), as
 * what it found can't be told from what was lost. `text`: what is judged, which sets what the
 * extra readings may cost (`extraWorkLimit`).
 */
export function bounded<T>(run: () => T, otherwise: T, text = ""): T {
  if (depth > 0) return within(run, otherwise);
  start(otherwise === TOO_INVOLVED, text);
  try {
    const first = within(run, otherwise);
    if (!collecting) return first;
    const risks = [first as RiskAssessment, ...added()];
    if (cutShort) {
      const found = matched;
      // Read again only when the extra readings counted work: otherwise, as they found nothing
      // (`matched`), the reading without them is this one again, cut short at the same place.
      if (extraWork) {
        spent = 0;
        plain = true;
        try {
          risks.push(within(run, otherwise) as RiskAssessment);
        } finally {
          plain = false;
        }
      }
      if (found) risks.push(TOO_INVOLVED_HOME);
    }
    return mostSevere(risks) as T;
  } finally {
    end();
  }
}

/**
 * One of the readings of a judgement that reads its command once for each home (a prod preview's,
 * `./harden-preview-guard`), with the work limit afresh, as when each was a judgement of its own:
 * the work one reading takes never cuts the other short. The extra readings' limit, and what they
 * keep, stay the judgement's. Outside a judgement it is one (`bounded`).
 */
export function freshPass<T>(run: () => T, otherwise: T): T {
  if (depth === 0) return bounded(run, otherwise);
  const before = spent;
  spent = 0;
  try {
    return within(run, otherwise);
  } finally {
    spent = Math.max(before, spent);
  }
}

function within<T>(run: () => T, otherwise: T): T {
  depth += 1;
  try {
    return run();
  } catch (error) {
    if (error instanceof WorkLimit || error instanceof RangeError) {
      cutShort = true;
      return otherwise;
    }
    if (tooLargePattern(error)) {
      if (collecting) unfinished ??= PATTERN_TOO_LARGE;
      cutShort = true;
      return otherwise;
    }
    throw error;
  } finally {
    depth -= 1;
  }
}

/** The reason when a path's wildcards make a pattern too large to build. */
const PATTERN_TOO_LARGE = "Names a path with a pattern too large to check";

/**
 * True for the error a regular expression too large to build throws: a path's wildcards are
 * turned into one (`./wildcard`), so a long enough path can't be read that way.
 */
function tooLargePattern(error: unknown): boolean {
  return error instanceof SyntaxError && /regular expression/i.test(error.message);
}

/**
 * Called where reading on would take more work than a judgement has (`folderBudget`): the
 * judgement stops and asks with the weight of CodeDen's own files and `reason`, as the reading it
 * stopped might have found them. Outside a judgement it does nothing.
 */
function beyondBudget(reason: string): void {
  if (depth === 0) return;
  if (collecting) unfinished ??= reason;
  cutShort = true;
  throw new WorkLimit();
}

/** The most folders one command is judged to run in (`./run-folder`'s `runFolders`). */
export const MAX_RUN_FOLDERS = 256;
/** The most words read after the programs of one command that name a folder (`runFolders`). */
const MAX_FOLDER_WORDS = 1_000_000;
const TOO_MANY_FOLDERS = "Runs a command that names too many folders to check";

/**
 * The bound on the folders one command runs in (`./run-folder`'s `runFolders`): each program that
 * names folders reads the words after it (`words`), and each folder found counts (`folders`, the
 * number so far). Past either limit the judgement asks (`beyondBudget`): `make -C a -C a …`
 * repeated reads each word once per `make` and moves along a path that grows, which takes time
 * with the cube of the command's length.
 */
export function folderBudget(): {
  words: (count: number) => void;
  folders: (count: number) => void;
} {
  let read = 0;
  return {
    words: (count) => {
      read += count;
      if (read > MAX_FOLDER_WORDS) beyondBudget(TOO_MANY_FOLDERS);
    },
    folders: (count) => {
      if (count > MAX_RUN_FOLDERS) beyondBudget(TOO_MANY_FOLDERS);
    },
  };
}

/**
 * One judgement of a file tool's path (`inputs`: the paths and patterns it reads), with a length
 * limit and a work limit of its own: a path longer than `MAX_PATH_CHARS` asks without being read
 * (`PATH_TOO_LONG`), and one that takes more than `MAX_WORK_CHARS` of reading, or whose reading
 * fails, asks (`PATH_TOO_INVOLVED`). What the extra readings add counts too (`bounded`). Within
 * another judgement it is part of that one.
 */
export function judgedFile(inputs: readonly string[], run: () => RiskAssessment): RiskAssessment {
  if (depth > 0) return run();
  if (inputs.some((input) => input.length > MAX_PATH_CHARS)) return PATH_TOO_LONG;
  start(true, inputs.join(" "), true);
  depth += 1;
  try {
    const found = run();
    return mostSevere([found, ...added()]);
  } catch (error) {
    return tooLargePattern(error) ? homeAsk(PATTERN_TOO_LARGE) : PATH_TOO_INVOLVED;
  } finally {
    depth -= 1;
    end();
  }
}
