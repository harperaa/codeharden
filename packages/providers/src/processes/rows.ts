import { TRAILING_SLASHES } from "../harden/one-pass-patterns";

/** One row of the system process table, with what each platform can tell about it. */
export interface ProcessRow {
  pid: number;
  ppid: number;
  /** Full path of the executable, when readable. */
  exe: string | null;
  /**
   * The full command line, when readable. It can hold secrets: only matched against paths,
   * never logged or put in a message.
   */
  commandLine: string | null;
  /** Working directory, when readable (Linux and macOS; never on Windows, #608). */
  cwd: string | null;
  /** When the process started (ms since the epoch), where the platform reports it. */
  startedAt: number | null;
  /** It has a window of its own on this desktop (Windows; unknown elsewhere). */
  hasWindow?: true;
}

/** Path form for comparing: forward slashes, no trailing slash, lowercase on Windows. */
function norm(path: string, windows: boolean): string {
  const slashed = path.replace(/\\/g, "/").replace(TRAILING_SLASHES, "");
  return windows ? slashed.toLowerCase() : slashed;
}

/**
 * True when `path` is `dir` or inside it. Never true for a sibling whose name merely starts
 * with the folder's name (`.../abcd1234-2` is not inside `.../abcd1234`).
 */
export function pathIsInside(dir: string, path: string, windows: boolean): boolean {
  const d = norm(dir, windows);
  const p = norm(path, windows);
  return d !== "" && (p === d || p.startsWith(`${d}/`));
}

/** Characters that continue a path name: a match preceded by one is part of another path. */
const NAME_CHAR = /[\w.\-~]/;

/**
 * True when a command line names a file or folder inside `dir` (`<dir>/...`): a script, a
 * binary, a config. Naming the folder itself doesn't count (an editor opened on it), nor does
 * a longer path that merely contains it (`D:\copy\C:\wt\...`) or a sibling (`.../abcd1234-2`).
 * On Windows the Git Bash form (`/c/Users/...`) counts too.
 */
export function commandLineNamesInside(
  dir: string,
  commandLine: string,
  windows: boolean,
): boolean {
  const d = norm(dir, windows);
  if (!d) return false;
  const line = windows ? commandLine.replace(/\\/g, "/").toLowerCase() : commandLine;
  const forms = [d];
  const drive = /^([a-z]):\/(.*)$/.exec(d);
  if (windows && drive) forms.push(`/${drive[1]}/${drive[2]}`);
  for (const form of forms) {
    const needle = `${form}/`;
    for (let at = line.indexOf(needle); at !== -1; at = line.indexOf(needle, at + 1)) {
      const before = at === 0 ? "" : (line[at - 1] ?? "");
      if (before && (NAME_CHAR.test(before) || before === "/")) continue;
      const next = line[at + needle.length] ?? "";
      if (next && !/[\s"']/.test(next)) return true;
    }
  }
  return false;
}

/**
 * Whether a process runs from or in `dir`: its executable is inside, its working directory is
 * the folder or inside it, or its command line names something inside it.
 */
export function runsInside(dir: string, row: ProcessRow, windows: boolean): boolean {
  if (row.exe && pathIsInside(dir, row.exe, windows)) return true;
  if (row.cwd && pathIsInside(dir, row.cwd, windows)) return true;
  return row.commandLine !== null && commandLineNamesInside(dir, row.commandLine, windows);
}

/**
 * An unquoted command line that runs a program from a macOS app bundle, whose path may have
 * spaces (`/Applications/Visual Studio Code.app/Contents/MacOS/Electron --type=gpu`): an absolute
 * path up to the bundle's `Contents/MacOS/`, where no space comes before what reads as an
 * argument (another path, an option or a quote). Matches that folder.
 */
const BUNDLE_PROGRAM = /^\/(?:[^\s"']|\s(?![/"']|-\S))*?\.app\/Contents\/MacOS\//;

/**
 * The program a process runs: its executable, else the command line's (quoted) first word. Only
 * the command line is known on macOS, so a line running a program from an app bundle, whose path
 * may have spaces, yields the bundle's `Contents/MacOS/` folder instead (`BUNDLE_PROGRAM`). Never
 * any of its arguments, since processes are named by it in the log and in messages: with a quote
 * that doesn't close, where the program ends is unknown, so there is none.
 */
export function programPath(row: ProcessRow): string | null {
  if (row.exe) return row.exe;
  const line = row.commandLine?.trim();
  if (!line) return null;
  if (line.startsWith('"')) {
    const end = line.indexOf('"', 1);
    if (end !== -1) return line.slice(1, end) || null;
    const rest = line.slice(1);
    return /\s/.test(rest) ? null : rest;
  }
  return BUNDLE_PROGRAM.exec(line)?.[0] ?? line.split(/\s+/)[0] ?? null;
}
