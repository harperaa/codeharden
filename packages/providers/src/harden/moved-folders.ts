import type { RiskAssessment } from "../policy/assessment";
import { binName, unwrap } from "../policy/command-words";
import {
  currentJudgement,
  extraReading,
  extraReadingGaveUp,
  extraReadingMatched,
  extraReadingUnfinished,
  extraWorkOut,
  homeAsk,
  plainReading,
  spendExtra,
} from "../policy/harden-scan";
import { moveTo } from "../policy/locations";
import { isUnknownDir, isWin, type PathContext, samePath } from "../policy/paths";
import type { SimpleCommand } from "../policy/shell";
import { ON_DISK_ONLY } from "./file-system-names";
import { MOVERS } from "./folder-options";
import { movedReading, wordClimbs } from "./plain-folders";

/**
 * A command's paths read from the folder it moves to before it uses them (§11.2). This module is
 * CodeHarden's: upstream's check of a command's access to CodeDen's home (`codedenCommand`)
 * calls `fromMovedFolders` when it finds nothing in the shell's folder, in one line, and this
 * reading can only find more.
 *
 * A wrapper may start the command in another folder (`env -C dir`, `sudo -D dir`), and some tools
 * work in the folder an option names (`tar -C`, `git -C`, `make -C`, `pnpm --dir`, …,
 * `./folder-options`). Their relative paths name files there, so the command's words are read once
 * more from each such folder, all but the words naming the folders (which the tool opens from
 * where it starts, as the reading in the shell's folder has them). From a folder whose paths can't
 * reach CodeDen's home as written (`./plain-folders`), only the words that climb out of it with
 * `..` are read again in full, and the rest only where they lead on disk, or not at all. A command
 * line whose commands move to more than `MAX_MOVED` folders in all asks (`TOO_MANY_FOLDERS`; a
 * move to where the command already is doesn't count, and a command repeated word for word, in the
 * same folder, counts once), and each reading counts against the extra readings' limit
 * (`spendExtra`).
 */

/** Marks a context made for this reading, which is not read again. */
const MOVED = Symbol("read from a moved folder");

/**
 * The most folders the commands of one command line are read from besides their own (inside a
 * prod preview, for each home; the same command in the same folder once); past it, the line asks.
 */
export const MAX_MOVED = 8;

/** Where a command moves, and its words to read from there. */
export interface Moves {
  folders: PathContext[];
  /** The command's words without those naming the folders. */
  words: string[];
  /** Where the program is among `words` (the words before it are wrappers and assignments). */
  program: number;
}

/** True when `a` and `b` are known to be the same folder. */
function sameFolder(a: PathContext, b: PathContext, ctx: PathContext): boolean {
  const [x, y] = [a.dir ?? a.cwd, b.dir ?? b.cwd];
  return !isUnknownDir(x) && !isUnknownDir(y) && samePath(x, y, ctx);
}

/**
 * The wrappers' words without those naming their folder (`env -C dir`, `--chdir=dir`, `sudo -D
 * dir`): one of `chdir`, alone (with the option before it) or as an option's attached value.
 */
function withoutFolders(words: readonly string[], chdir: readonly string[]): string[] {
  const drop = new Set<number>();
  words.forEach((word, i) => {
    for (const dir of chdir) {
      if (word === dir) {
        drop.add(i);
        if (words[i - 1]?.startsWith("-")) drop.add(i - 1);
      } else if (word.startsWith("-") && word.endsWith(dir)) drop.add(i);
    }
  });
  return words.filter((_, i) => !drop.has(i));
}

/**
 * Where `cmd` reads its relative paths from besides where the shell is: the folder `env -C` or
 * `sudo -D` moves to, then each folder the program moves to (`MOVERS`), the program being its
 * first word after wrappers (`unwrap`), each but where the command already is. A tool's name
 * anywhere else is an argument (`brew install git make`); a command a tool runs from its words
 * (`xargs`, `find -exec`, `pnpm exec`) is judged as a command of its own, with its own first word.
 * Undefined when that is more than `MAX_MOVED` folders.
 */
export function movedFolders(cmd: SimpleCommand, ctx: PathContext): Moves | undefined {
  const { tokens, chdir } = unwrap(cmd.words);
  const folders: PathContext[] = [];
  const add = (here: PathContext, before: PathContext) => {
    if (!sameFolder(here, before, ctx) && !sameFolder(here, ctx, ctx)) folders.push(here);
  };
  let base = ctx;
  for (const dir of chdir) base = moveTo(dir, base);
  if (chdir.length > 0) add(base, ctx);
  const mover = MOVERS.get(binName(tokens[0]));
  const named = mover?.folders(tokens.slice(1)) ?? [];
  let here = base;
  for (const { dir } of named) {
    const from = mover?.chain === "relative" ? here : base;
    here = moveTo(dir, from);
    add(here, from);
    if (folders.length > MAX_MOVED) return undefined;
  }
  // The tool opens the folders its options name from where it starts: those words are left out.
  const dropped = new Set(named.flatMap(({ at }) => at.map((i) => i + 1)));
  const prefix = withoutFolders(cmd.words.slice(0, cmd.words.length - tokens.length), chdir);
  const words = [...prefix, ...tokens.filter((_, i) => !dropped.has(i))];
  return { folders, words, program: prefix.length };
}

/**
 * The verdict on a command line that works in more folders than its paths are read from: every
 * level asks, read-only sessions included (a command that only reads is let through by them
 * otherwise).
 */
export const TOO_MANY_FOLDERS: RiskAssessment = {
  risky: true,
  action: "outside_worktree",
  reason: `Runs commands that work in more folders than their paths are checked from (${MAX_MOVED} in one command line), so it isn't known what they reach there`,
  always: true,
};

/** The reason of the ask when this reading fails. */
const FAILED = "Runs a command that couldn't be checked against CodeDen's own files";

/**
 * What the moved-folder reading keeps for one judgement (one command line, both readings of a prod
 * preview included): the folders read so far, by CodeDen home (each folder of each command once,
 * however many ways the line is read), and what reading each folder needs (`readingFrom`), by
 * context and folder.
 */
interface LineReading {
  judgement: number | undefined;
  /** By home: each folder a command was read from, with the command's words. */
  moved: Map<string, Set<string>>;
  plain: Map<string, Reading>;
}

let line: LineReading | undefined;

function lineReading(): LineReading {
  const judgement = currentJudgement();
  if (judgement === undefined || line?.judgement !== judgement) {
    line = { judgement, moved: new Map(), plain: new Map() };
  }
  return line;
}

type Reading = ReturnType<typeof movedReading>;

/**
 * What reading a command's words that don't climb (`wordClimbs`) from `here` can find that
 * reading them in `ctx` doesn't (memoised).
 */
function readingFrom(here: PathContext, ctx: PathContext, kept: LineReading): Reading {
  if (here.dir === undefined) return "anything";
  const key = [ctx.platform, ctx.codedenHome, ctx.cwd, ctx.dir, ctx.psDrive, here.dir].join("\0");
  const known = kept.plain.get(key);
  if (known !== undefined) return known;
  spendExtra(here.dir.length + FOLDER_COST);
  const found = movedReading(here, ctx, false);
  kept.plain.set(key, found);
  return found;
}

/** What deciding what a folder can find counts (`spendExtra`), besides its name. */
const FOLDER_COST = 256;

/**
 * What reading words again from one folder counts per character of them (`spendExtra`): every
 * check of the home runs again on each word, as long as the reading in the shell's folder takes
 * (about what the judgement's limit gives each character, `extraWorkLimit`), or (`on disk`) the
 * words are only gone through again, their paths' own readings counting for themselves.
 */
const READ_COST: Record<Exclude<Reading, "nothing">, number> = { anything: 96, "on disk": 8 };

/**
 * What `check` (`codedenCommand` itself) finds when `cmd` is read from each folder it moves to
 * (`movedFolders`); undefined when it finds nothing, without a CodeDen home, or in a context this
 * reading made. When the folders are too many to read, this reading alone is left out and the
 * judgement's verdict is at least `TOO_MANY_FOLDERS` (`extraReadingGaveUp`), so the other readings of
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
    undefined,
  );
}

/** Past a limit on folders: the judgement asks (`TOO_MANY_FOLDERS`) after its other readings. */
const tooMany = () => (extraReadingGaveUp(TOO_MANY_FOLDERS) ? undefined : TOO_MANY_FOLDERS);

/** The characters of `words`, as read. */
const sizeOf = (words: readonly string[]) => words.reduce((sum, word) => sum + word.length + 1, 0);

/**
 * The words read in full from a folder whose other words need less: the wrappers and the program,
 * the options (where a flag such as `-r` or `/s` changes what a path reaches), and the words that
 * climb.
 */
function climbingPart(moves: Moves, ctx: PathContext): string[] {
  const win = isWin(ctx);
  return moves.words.filter(
    (word, i) =>
      i <= moves.program ||
      word.startsWith("-") ||
      (win && word.startsWith("/")) ||
      wordClimbs(word, ctx),
  );
}

function readMoved<T extends PathContext>(
  cmd: SimpleCommand,
  ctx: T,
  feeds: boolean,
  check: (cmd: SimpleCommand, ctx: T, feeds: boolean) => RiskAssessment | undefined,
): RiskAssessment | undefined {
  const moves = movedFolders(cmd, ctx);
  if (!moves) return tooMany();
  if (moves.folders.length === 0) return undefined;
  const kept = lineReading();
  const home = ctx.codedenHome as string;
  // The same command in the same folder counts once: a line is read several ways (variables,
  // shells), and each reading meets its commands again.
  const moved = kept.moved.get(home) ?? new Set<string>();
  kept.moved.set(home, moved);
  const said = cmd.words.join("\0");
  for (const here of moves.folders) moved.add(`${here.dir ?? ""}\0${said}`);
  if (moved.size > MAX_MOVED) return tooMany();
  const climbing = moves.words.some((word) => wordClimbs(word, ctx))
    ? climbingPart(moves, ctx)
    : [];
  const rest = moves.words.filter((word) => !wordClimbs(word, ctx));
  // Redirections, here-strings and PowerShell's drive variables are opened by the shell where it
  // is, before the command moves: `check` judges them there, in `ctx`, so they are left out here.
  const read = (words: string[], here: PathContext, reading: Exclude<Reading, "nothing">) => {
    spendExtra(sizeOf(words) * READ_COST[reading]);
    // Enumerable, so a context spread from this one keeps the marks.
    const moved = Object.defineProperty({ ...here }, MOVED, { value: true, enumerable: true });
    if (reading === "on disk") {
      Object.defineProperty(moved, ON_DISK_ONLY, { value: true, enumerable: true });
    }
    const command: SimpleCommand = {
      ...cmd,
      words,
      writes: [],
      reads: undefined,
      input: undefined,
    };
    return check(command, moved as T, feeds);
  };
  for (const here of moves.folders) {
    if (extraWorkOut()) return undefined;
    const reading = readingFrom(here, ctx, kept);
    let found: RiskAssessment | undefined;
    if (reading === "anything") found = read(moves.words, here, "anything");
    else {
      if (climbing.length > 0) found = read(climbing, here, "anything");
      if (!found && reading === "on disk") found = read(rest, here, "on disk");
    }
    if (found) {
      extraReadingMatched();
      return found;
    }
  }
  return undefined;
}
