import { matchesLong } from "../policy/read-only-options";

/**
 * The options by which tools work in another folder (`tar -C`, `git -C`, `make -C`, `pnpm --dir`,
 * …), for the moved-folder reading (`./moved-folders`, §11.2). This module is CodeHarden's.
 *
 * Each reader gives the folders a tool's arguments name, in order, and which arguments name them
 * (the option and its value, or the one word holding both): the tool opens those from where it
 * starts, so they are read from there and never again from the folder they move to.
 */

/** A folder an option names, and the arguments (by index) that name it. */
export interface Named {
  dir: string;
  at: number[];
}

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
  out: Named[],
  optional = "",
): number {
  const arg = args[i] as string;
  for (let k = 1; k < arg.length; k += 1) {
    const c = arg[k] as string;
    if (optional.includes(c)) return 1;
    if (c !== letter && !valued.includes(c)) continue;
    const attached = arg.slice(k + 1);
    const word = attached || args[i + 1];
    if (c === letter && word !== undefined)
      out.push({ dir: word, at: attached ? [i] : [i, i + 1] });
    return attached ? 1 : 2;
  }
  return 1;
}

/** `--name=dir` or `--name dir` at `i`: the folder and the words naming it, and the next index. */
function longFolder(args: readonly string[], i: number): [Named | undefined, number] {
  const arg = args[i] as string;
  const eq = arg.indexOf("=");
  if (eq >= 0) return [{ dir: arg.slice(eq + 1), at: [i] }, i + 1];
  const word = args[i + 1];
  return [word === undefined ? undefined : { dir: word, at: [i, i + 1] }, i + 2];
}

/**
 * `tar`'s `-C dir`, `-Cdir`, `--directory[=]dir` and `--cd dir`, each relative to the one before.
 * In the old form (`tar xCf dir file`), the letters of the first word take the words after it.
 */
function tarFolders(args: readonly string[]): Named[] {
  const out: Named[] = [];
  const first = args[0];
  let i = 0;
  if (first !== undefined && /^[A-Za-z]+$/.test(first)) {
    let next = 1;
    for (const c of first) {
      if (c === "C" && args[next] !== undefined)
        out.push({ dir: args[next] as string, at: [next] });
      if (c === "C" || TAR_VALUED.includes(c)) next += 1;
    }
    i = next;
  }
  while (i < args.length) {
    const arg = args[i] as string;
    if (arg === "--") break;
    if (arg.startsWith("--")) {
      const name = arg.split("=")[0] ?? "";
      if (!matchesLong(name, "--directory") && name !== "--cd") {
        i += 1;
        continue;
      }
      const [named, next] = longFolder(args, i);
      if (named) out.push(named);
      i = next;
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
function gitFolders(args: readonly string[]): Named[] {
  const out: Named[] = [];
  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i] as string;
    if (!arg.startsWith("-") || arg === "--") break;
    if (arg === "-C") {
      const word = args[i + 1];
      if (word !== undefined) out.push({ dir: word, at: [i, i + 1] });
      i += 1;
    } else if (arg.startsWith("-C")) out.push({ dir: arg.slice(2), at: [i] });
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
  return (args: readonly string[]): Named[] => {
    const out: Named[] = [];
    for (let i = 0; i < args.length; i += 1) {
      const arg = args[i] as string;
      if (arg === "--") break;
      const long = longs.find((name) => arg.startsWith("--") && matchesLong(arg, name));
      const short = shorts.find((name) => arg.startsWith(name) && !arg.startsWith("--"));
      if (long) {
        const [named, next] = longFolder(args, i);
        if (named) out.push(named);
        i = next - 1;
      } else if (short) {
        if (arg.length > short.length) {
          out.push({ dir: arg.slice(short.length).replace(/^=/, ""), at: [i] });
        } else {
          const word = args[i + 1];
          if (word !== undefined) out.push({ dir: word.replace(/^=/, ""), at: [i, i + 1] });
          i += 1;
        }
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
  return (args: readonly string[]): Named[] => {
    const out: Named[] = [];
    let i = 0;
    while (i < args.length) {
      const arg = args[i] as string;
      if (arg === "--") break;
      if (arg.startsWith("--")) {
        const eq = arg.indexOf("=");
        if (!matchesLong(eq >= 0 ? arg.slice(0, eq) : arg, "--directory")) {
          i += 1;
          continue;
        }
        const [named, next] = longFolder(args, i);
        if (named) out.push(named);
        i = next;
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
function goFolders(args: readonly string[]): Named[] {
  const first = args[0];
  const match = first === undefined ? null : /^--?C(?:=(.*))?$/.exec(first);
  if (!match) return [];
  if (match[1] !== undefined) return [{ dir: match[1], at: [0] }];
  return args[1] === undefined ? [] : [{ dir: args[1], at: [0, 1] }];
}

/** `jar … -C dir file`: each `-C` names the folder of the file after it, from where jar runs. */
function jarFolders(args: readonly string[]): Named[] {
  const out: Named[] = [];
  for (let i = 0; i < args.length; i += 1) {
    if (args[i] === "-C" && args[i + 1] !== undefined) {
      out.push({ dir: args[i + 1] as string, at: [i, i + 1] });
      i += 1;
    }
  }
  return out;
}

/** How a tool's folders follow one another: each from the one before, or each from the start. */
export type Chain = "relative" | "each";

/** The tools that work in a folder an option names, by program name. */
export const MOVERS: ReadonlyMap<
  string,
  { folders: (args: readonly string[]) => Named[]; chain: Chain }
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
