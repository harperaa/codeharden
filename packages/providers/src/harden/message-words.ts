/**
 * Words of `git` and `gh` that are only text (§11.2). This module is CodeHarden's: the rules that
 * look for a sign-in or a secrets file among a command's words leave these out.
 *
 * `git commit -m "Read ~/.codex/auth.json once"` and `gh pr create --title … --body …` name a file
 * in a message; neither opens it. The options that do read a file (`-F`, `--body-file`,
 * `--notes-file`) and a file read into the message (`-m "$(cat x)"`) are read as before.
 */

const GIT_MESSAGES = new Set(["commit", "tag", "merge", "notes", "stash"]);
const GH_MESSAGES = new Set(["pr", "issue", "release"]);
const GH_TEXT = new Set([
  ...["-t", "--title", "-b", "--body", "-n", "--notes", "-c", "--comment", "--subject"],
]);
const GH_BOUND = /^--(?:title|body|notes|comment|subject)=/;
/** `-m` alone, after options that take no value (`-am`), or with its text (`-mtext`). */
const GIT_SHORT = /^-[aesvqnp]*m/;
/** Options of these commands that take no value, so the word after one is an option again. */
const NO_VALUE = new Set([
  ...["-a", "-s", "-v", "-q", "-n", "-e", "-d", "-f", "-w", "-p", "-u", "--all", "--amend"],
  ...["--signoff", "--no-verify", "--allow-empty", "--annotate", "--sign", "--force", "--no-ff"],
  ...["--draft", "--web", "--fill", "--prerelease", "--latest", "--generate-notes", "--quiet"],
  ...["--verbose", "--no-edit", "--squash", "--merge", "--rebase", "--auto", "--delete-branch"],
]);

/** `args` without the words that are only a message of `bin` (`git` or `gh`). */
export function withoutMessages(bin: string, args: string[]): string[] {
  const [group = ""] = args;
  const git = bin === "git" && GIT_MESSAGES.has(group);
  if (!git && !(bin === "gh" && GH_MESSAGES.has(group))) return args;
  const out: string[] = [];
  /** The word before is an option that may take this one as its value (`-F -m`). */
  let taken = false;
  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i] as string;
    if (arg === "--") return [...out, ...args.slice(i)];
    const text = taken ? "none" : messageIn(arg, git);
    if (text === "none") {
      out.push(arg);
      taken = !taken && arg.startsWith("-") && !arg.includes("=") && !NO_VALUE.has(arg);
      continue;
    }
    if (text === "next") i += 1;
    taken = false;
  }
  return out;
}

/** Whether `arg` is an option with a message: in the `next` word, or written `onto` it. */
function messageIn(arg: string, git: boolean): "next" | "onto" | "none" {
  if (!git) return GH_TEXT.has(arg) ? "next" : GH_BOUND.test(arg) ? "onto" : "none";
  if (arg === "--message") return "next";
  const short = GIT_SHORT.exec(arg)?.[0];
  if (short !== undefined) return short === arg ? "next" : "onto";
  return arg.startsWith("--message=") ? "onto" : "none";
}
