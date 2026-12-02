import type { RiskAssessment } from "../policy/assessment";
import { binName, unwrap } from "../policy/command-words";
import { moveTo } from "../policy/locations";
import type { PathContext } from "../policy/paths";
import { matchesLong } from "../policy/read-only-options";
import type { SimpleCommand } from "../policy/shell";

/**
 * A command's paths read from the folder it moves to before it uses them (§11.2). This module is
 * CodeHarden's: upstream's check of a command's access to CodeDen's home (`codedenCommand`)
 * calls `fromMovedFolders` first, in one line, and this reading can only find more.
 *
 * A wrapper may start the command in another folder (`env -C dir`, `sudo -D dir`), and `tar`
 * (`gtar`, `bsdtar`) reads the files it is given from the folder its `-C` names. Their relative
 * paths name files there, so the command is read once more from each such folder.
 */

/** Marks a context made for this reading, which is not read again. */
const MOVED = Symbol("read from a moved folder");

const TARS: ReadonlySet<string> = new Set(["tar", "gtar", "bsdtar"]);
/** tar's short options that take a value, besides `-C` (so the rest of their word is no option). */
const TAR_VALUED = "fbFgHIKLNTVX";

/**
 * The folders `tar`'s `-C dir`, `-Cdir`, `--directory[=]dir` and `--cd dir` name, in order,
 * each relative to the one before. In the old form (`tar xCf dir file`), the letters of the first
 * word take the words after it in turn.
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
  for (; i < args.length; i += 1) {
    const arg = args[i] as string;
    if (arg === "--") break;
    if (arg.startsWith("--")) {
      const [name = "", ...rest] = arg.split("=");
      if (!matchesLong(name, "--directory") && name !== "--cd") continue;
      const word = rest.length > 0 ? rest.join("=") : args[++i];
      if (word !== undefined) out.push(word);
    } else if (/^-[^-]/.test(arg)) {
      for (let k = 1; k < arg.length; k += 1) {
        const c = arg[k] as string;
        if (c !== "C" && !TAR_VALUED.includes(c)) continue;
        const word = arg.slice(k + 1) || args[++i];
        if (c === "C" && word !== undefined) out.push(word);
        break;
      }
    }
  }
  return out;
}

/**
 * Where `cmd` reads its relative paths from besides where the shell is: the folder `env -C` or
 * `sudo -D` moves to, then each folder a `tar` in its words moves to.
 */
export function movedFolders(cmd: SimpleCommand, ctx: PathContext): PathContext[] {
  const { tokens, chdir } = unwrap(cmd.words);
  let base = ctx;
  for (const dir of chdir) base = moveTo(dir, base);
  const out = chdir.length > 0 ? [base] : [];
  for (const [k, token] of tokens.entries()) {
    if (!TARS.has(binName(token))) continue;
    let here = base;
    for (const dir of tarFolders(tokens.slice(k + 1))) {
      here = moveTo(dir, here);
      out.push(here);
    }
  }
  return out;
}

/**
 * What `check` (`codedenCommand` itself) finds when `cmd` is read from each folder it moves to
 * (`movedFolders`); undefined when it finds nothing, without a CodeDen home, or in a context this
 * reading made.
 */
export function fromMovedFolders<T extends PathContext>(
  cmd: SimpleCommand,
  ctx: T,
  feeds: boolean,
  check: (cmd: SimpleCommand, ctx: T, feeds: boolean) => RiskAssessment | undefined,
): RiskAssessment | undefined {
  if (!ctx.codedenHome || (ctx as { [MOVED]?: true })[MOVED]) return undefined;
  for (const here of movedFolders(cmd, ctx)) {
    // Enumerable, so a context spread from this one keeps the mark.
    const moved = Object.defineProperty({ ...here }, MOVED, { value: true, enumerable: true });
    const found = check(cmd, moved as T, feeds);
    if (found) return found;
  }
  return undefined;
}
