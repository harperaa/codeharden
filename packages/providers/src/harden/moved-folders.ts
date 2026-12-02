import type { RiskAssessment } from "../policy/assessment";
import { binName, unwrap } from "../policy/command-words";
import {
  extraReading,
  extraReadingGaveUp,
  extraReadingMatched,
  extraReadingUnfinished,
  homeAsk,
  plainReading,
  spend,
  TOO_INVOLVED,
} from "../policy/harden-scan";
import { moveTo } from "../policy/locations";
import type { PathContext } from "../policy/paths";
import { matchesLong } from "../policy/read-only-options";
import type { SimpleCommand } from "../policy/shell";

/**
 * A command's paths read from the folder it moves to before it uses them (§11.2). This module is
 * CodeHarden's: upstream's check of a command's access to CodeDen's home (`codedenCommand`)
 * calls `fromMovedFolders` first, in one line, and this reading can only find more.
 *
 * A wrapper may start the command in another folder (`env -C dir`, `sudo -D dir`), and some tools
 * work in the folder an option names (`tar -C`, `git -C`, `make -C`, `pnpm --dir`, …, `MOVERS`).
 * Their relative paths name files there, so the command is read once more from each such folder.
 * A command that moves to more than `MAX_MOVED` folders, or whose words would be read too many
 * times to find them, asks (`TOO_INVOLVED`), and each reading counts against the command's work
 * limit (`spend`).
 */

/** Marks a context made for this reading, which is not read again. */
const MOVED = Symbol("read from a moved folder");

/** The most folders one command is read from besides its own; past it, the command asks. */
export const MAX_MOVED = 8;

/** tar's short options that take a value, besides `-C` (so the rest of their word is no option). */
const TAR_VALUED = "fbFgHIKLNTVX";

/**
 * The folders a short-option cluster names with `letter` (`-C dir`, `-Cdir`, `-xC dir`), where
 * the letters in `valued` take the rest of the word (or the next word) as their value, and those
 * in `optional` only the rest of the word. Returns how many words were used.
 */
function shortFolder(
  args: readonly string[],
  i: number,
  letter: string,
  valued: string,
  out: string[],
  optional = "",
): number {
  const arg = args[i] as string;
  for (let k = 1; k < arg.length; k += 1) {
    const c = arg[k] as string;
    if (optional.includes(c)) return 1;
    if (c !== letter && !valued.includes(c)) continue;
    const attached = arg.slice(k + 1);
    const word = attached || args[i + 1];
    if (c === letter && word !== undefined) out.push(word);
    return attached ? 1 : 2;
  }
  return 1;
}

/**
 * `tar`'s `-C dir`, `-Cdir`, `--directory[=]dir` and `--cd dir`, each relative to the one before.
 * In the old form (`tar xCf dir file`), the letters of the first word take the words after it.
 */
function tarFolders(args: readonly string[]): string[] {
  const out: string[] = [];
  const first = args[0];
  let i = 0;
  if (first !== undefined && /^[A-Za-z]+$/.test(first)) {
    let next = 1;
    for (const c of first) {
      if (c === "C" && args[next] !== undefined) out.push(args[next] as string);
      if (c === "C" || TAR_VALUED.includes(c)) next += 1;
    }
    i = next;
  }
  while (i < args.length) {
    const arg = args[i] as string;
    if (arg === "--") break;
    if (arg.startsWith("--")) {
      const [name = "", ...rest] = arg.split("=");
      i += 1;
      if (!matchesLong(name, "--directory") && name !== "--cd") continue;
      const word = rest.length > 0 ? rest.join("=") : args[i++];
      if (word !== undefined) out.push(word);
    } else if (/^-[^-]/.test(arg)) {
      i += shortFolder(args, i, "C", TAR_VALUED, out);
    } else i += 1;
  }
  return out;
}

/** git's options before its subcommand that take the next word as their value. */
const GIT_VALUED = new Set([
  "-c",
  "--git-dir",
  "--work-tree",
  "--namespace",
  "--super-prefix",
  "--config-env",
  "--attr-source",
]);

/** `git -C dir` (each relative to the one before), only before the subcommand. */
function gitFolders(args: readonly string[]): string[] {
  const out: string[] = [];
  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i] as string;
    if (!arg.startsWith("-") || arg === "--") break;
    if (arg === "-C") {
      const word = args[++i];
      if (word !== undefined) out.push(word);
    } else if (arg.startsWith("-C")) out.push(arg.slice(2));
    else if (GIT_VALUED.has(arg)) i += 1;
  }
  return out;
}

/**
 * The folders a tool's options name: each short option in `shorts` (alone, or with its value
 * attached) and each long one in `longs` (with `=value` or the next word, and as a prefix where
 * the tool takes one), up to `--`.
 */
function optionFolders(shorts: string[], longs: string[]) {
  return (args: readonly string[]): string[] => {
    const out: string[] = [];
    for (let i = 0; i < args.length; i += 1) {
      const arg = args[i] as string;
      if (arg === "--") break;
      const long = longs.find((name) => arg.startsWith("--") && matchesLong(arg, name));
      const short = shorts.find((name) => arg.startsWith(name) && !arg.startsWith("--"));
      if (long) {
        const eq = arg.indexOf("=");
        const word = eq >= 0 ? arg.slice(eq + 1) : args[++i];
        if (word !== undefined) out.push(word);
      } else if (short) {
        const word = arg.length > short.length ? arg.slice(short.length) : args[++i];
        if (word !== undefined) out.push(word.replace(/^=/, ""));
      }
    }
    return out;
  };
}

/**
 * The folders a tool names with the short option `letter` in a cluster (`-C dir`, `-sC dir`;
 * `valued` and `optional` as for `shortFolder`) or with `--directory[=]dir`, up to `--`.
 */
function clusterFolders(letter: string, valued: string, optional = "") {
  return (args: readonly string[]): string[] => {
    const out: string[] = [];
    let i = 0;
    while (i < args.length) {
      const arg = args[i] as string;
      if (arg === "--") break;
      if (arg.startsWith("--")) {
        const eq = arg.indexOf("=");
        const name = eq >= 0 ? arg.slice(0, eq) : arg;
        i += 1;
        if (!matchesLong(name, "--directory")) continue;
        const word = eq >= 0 ? arg.slice(eq + 1) : args[i++];
        if (word !== undefined) out.push(word);
      } else if (/^-[^-]/.test(arg)) {
        i += shortFolder(args, i, letter, valued, out, optional);
      } else i += 1;
    }
    return out;
  };
}

/** `make -C dir`, `-sC dir`, `--directory[=]dir`; `-j` and `-l` take only an attached value. */
const makeFolders = clusterFolders("C", "fIoWE", "jl");

/** `cpio -D dir`, `-idD dir`, `--directory[=]dir`. */
const cpioFolders = clusterFolders("D", "EFHIOMRC");

/** `go -C dir` (also `-C=dir`, `--C dir`), which go takes only as its first option. */
function goFolders(args: readonly string[]): string[] {
  const first = args[0];
  const match = first === undefined ? null : /^--?C(?:=(.*))?$/.exec(first);
  if (!match) return [];
  const word = match[1] ?? args[1];
  return word === undefined ? [] : [word];
}

/** `jar … -C dir file`: each `-C` names the folder of the file after it, from where jar runs. */
function jarFolders(args: readonly string[]): string[] {
  const out: string[] = [];
  for (let i = 0; i < args.length; i += 1) {
    if (args[i] === "-C" && args[i + 1] !== undefined) out.push(args[++i] as string);
  }
  return out;
}

/** How a tool's folders follow one another: each from the one before, or each from the start. */
type Chain = "relative" | "each";

/** The tools that work in a folder an option names, by program name. */
const MOVERS: ReadonlyMap<
  string,
  { folders: (args: readonly string[]) => string[]; chain: Chain }
> = new Map([
  ...["tar", "gtar", "bsdtar"].map(
    (bin) => [bin, { folders: tarFolders, chain: "relative" as Chain }] as const,
  ),
  ["git", { folders: gitFolders, chain: "relative" }],
  ["uv", { folders: optionFolders([], ["--directory"]), chain: "relative" }],
  ["pnpm", { folders: optionFolders(["-C"], ["--dir"]), chain: "relative" }],
  ["npm", { folders: optionFolders(["-C"], ["--prefix"]), chain: "relative" }],
  ["yarn", { folders: optionFolders([], ["--cwd"]), chain: "relative" }],
  ["make", { folders: makeFolders, chain: "relative" }],
  ["gmake", { folders: makeFolders, chain: "relative" }],
  ["go", { folders: goFolders, chain: "relative" }],
  ["jar", { folders: jarFolders, chain: "each" }],
  ["ninja", { folders: optionFolders(["-C"], []), chain: "relative" }],
  ["bun", { folders: optionFolders([], ["--cwd"]), chain: "relative" }],
  ["cpio", { folders: cpioFolders, chain: "relative" }],
  ["just", { folders: optionFolders(["-d"], ["--working-directory"]), chain: "relative" }],
  ["parallel", { folders: optionFolders([], ["--wd", "--workdir"]), chain: "relative" }],
]);

/**
 * Where `cmd` reads its relative paths from besides where the shell is: the folder `env -C` or
 * `sudo -D` moves to, then each folder a tool in its words moves to (`MOVERS`). Undefined when
 * that is more than `MAX_MOVED` folders, or finding them would read the command's words more than
 * a few times over (one tool's name after another's, each read to the end).
 */
export function movedFolders(cmd: SimpleCommand, ctx: PathContext): PathContext[] | undefined {
  const { tokens, chdir } = unwrap(cmd.words);
  let base = ctx;
  for (const dir of chdir) base = moveTo(dir, base);
  const out = chdir.length > 0 ? [base] : [];
  let read = 0;
  const allowed = 4 * tokens.length + 64;
  for (const [k, token] of tokens.entries()) {
    const mover = MOVERS.get(binName(token));
    if (!mover) continue;
    read += tokens.length - k;
    if (read > allowed) return undefined;
    let here = base;
    for (const dir of mover.folders(tokens.slice(k + 1))) {
      here = moveTo(dir, mover.chain === "relative" ? here : base);
      out.push(here);
      if (out.length > MAX_MOVED) return undefined;
    }
  }
  return out;
}

/** The reason of the ask when this reading fails. */
const FAILED = "Runs a command that couldn't be checked against CodeDen's own files";

/**
 * What `check` (`codedenCommand` itself) finds when `cmd` is read from each folder it moves to
 * (`movedFolders`); undefined when it finds nothing, without a CodeDen home, or in a context this
 * reading made. When the folders are too many to read, this reading alone is left out and the
 * judgement's verdict is at least `TOO_INVOLVED` (`extraReadingGaveUp`), so the other readings of
 * the command still count. An error in this reading asks with the home's weight.
 */
export function fromMovedFolders<T extends PathContext>(
  cmd: SimpleCommand,
  ctx: T,
  feeds: boolean,
  check: (cmd: SimpleCommand, ctx: T, feeds: boolean) => RiskAssessment | undefined,
): RiskAssessment | undefined {
  if (!ctx.codedenHome || plainReading() || (ctx as { [MOVED]?: true })[MOVED]) return undefined;
  return extraReading(
    () => readMoved(cmd, ctx, feeds, check),
    () => (extraReadingUnfinished(FAILED) ? undefined : homeAsk(FAILED)),
  );
}

function readMoved<T extends PathContext>(
  cmd: SimpleCommand,
  ctx: T,
  feeds: boolean,
  check: (cmd: SimpleCommand, ctx: T, feeds: boolean) => RiskAssessment | undefined,
): RiskAssessment | undefined {
  const folders = movedFolders(cmd, ctx);
  if (!folders) return extraReadingGaveUp() ? undefined : TOO_INVOLVED;
  const size = cmd.words.reduce((sum, word) => sum + word.length + 1, 0);
  // Redirections, here-strings and PowerShell's drive variables are opened by the shell where it
  // is, before the command moves: `check` judges them there, in `ctx`, so they are left out here.
  const words: SimpleCommand = { ...cmd, writes: [], reads: undefined, input: undefined };
  for (const here of folders) {
    // Each reading reads the whole command again.
    spend(size);
    // Enumerable, so a context spread from this one keeps the mark.
    const moved = Object.defineProperty({ ...here }, MOVED, { value: true, enumerable: true });
    const found = check(words, moved as T, feeds);
    if (found) {
      extraReadingMatched();
      return found;
    }
  }
  return undefined;
}
