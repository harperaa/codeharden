import { forbidden, ServiceError } from "../errors";
import type { Exec } from "../exec";
import { secretFileCheck } from "../secret-files";
import type { Borrowed } from "./setup-borrow";
import { type Located, listed, locate, unhurried } from "./setup-files";
import { gitPaths, LIST_MAX, reasonOf, runGit } from "./setup-git";
import { blobsIn, blobsOnTheWay, refuseFiltered, refuseStored } from "./setup-lfs";

/**
 * Secrets on their way into a project's first commit or its first push (`setup-commit.ts`,
 * `setup-guide.ts`): by a file's name, and by keys in its contents. Git does the searching, in
 * exactly what is committed or pushed: the contents as git stores them, the whole history and the
 * commit messages. A project where more than that leaves the computer, or where git stores
 * something else than the file, is left to the person (`setup-lfs.ts`).
 */

/** A file still in the folder, one in the commit just made, or one anywhere in the history. */
type Where = "folder" | "commit" | "history";

/** Refuse, naming what was found. */
function refuse(found: string[], what: string, fix: string): void {
  if (found.length === 0) return;
  throw forbidden(`Stopped: ${what}: ${listed(found)}. ${fix}`, "secret_files");
}

const PLACE: Record<Where, string> = {
  folder: "the project folder has files that look like secrets",
  commit: "the commit was made, but a git hook changed it, and it has files that look like secrets",
  history: "the project's git history has files that look like secrets",
};
const AMEND =
  "The commit is only on this computer, and CodeDen won't push it like this. Correct it in a terminal with `git commit --amend`, then try again.";
/** Refuse files whose name, or real place, is that of a secret (`secret-files.ts`). */
export async function refuseSecretNames(
  files: Located[],
  home: string,
  where: Where,
): Promise<void> {
  const isSecret = secretFileCheck(home);
  const found: string[] = [];
  await unhurried(files, (file) => {
    if (isSecret(file)) found.push(file.path);
  });
  const fixes: Record<Where, string> = {
    folder:
      "Add them to .gitignore (or move them out of the folder), then try again. Nothing was committed.",
    commit: AMEND,
    history:
      "Pushing would publish them, also when a later commit deleted them. Take them out of the history (or add them to .gitignore before the first commit), then try again. Nothing was created or pushed.",
  };
  refuse(found, PLACE[where], fixes[where]);
}

/**
 * Keys that say what they are by their format: private keys, and the tokens of GitHub, the model
 * providers, Stripe, Slack, GitLab, npm, AWS, Google and Hugging Face. As POSIX expressions, so
 * git searches files and history itself. Only formats nothing ordinary has: a file refused by
 * mistake stops a person's first push. `word`: only where no letter or digit comes before it.
 */
const KEY_FORMATS: { key: string; word?: true }[] = [
  { key: "-----BEGIN [A-Z ]*PRIVATE KEY-----" },
  { key: "gh[pousr]_[A-Za-z0-9]{36}" },
  { key: "github_pat_[A-Za-z0-9_]{50}" },
  { key: "sk-(ant|proj|svcacct)-[A-Za-z0-9_-]{24}", word: true },
  { key: "sk-[A-Za-z0-9]{40}", word: true },
  { key: "[rs]k_live_[A-Za-z0-9]{20}" },
  { key: "xox[abprs]-[0-9A-Za-z-]{20}" },
  { key: "glpat-[A-Za-z0-9_-]{20}" },
  { key: "npm_[A-Za-z0-9]{36}" },
  { key: "A[KS]IA[A-Z0-9]{16}" },
  { key: "AIza[A-Za-z0-9_-]{35}" },
  { key: "hf_[A-Za-z0-9]{34}" },
];

/**
 * The same key in UTF-16, which Windows PowerShell writes with `>`: a zero byte between every two
 * characters, in either byte order. An expression can't hold a zero byte, so it is asked for as
 * a byte that is no printable character.
 */
function inUtf16(key: string): string {
  const zero = "[^ -~]";
  let first = true;
  return key.replace(/(\[[^\]]*\]|[^()|])(\{\d+\}|\*)?/g, (_, character, times = "") => {
    const spaced = first ? character : `${zero}${character}`;
    first = false;
    return times ? `(${spaced})${times}` : spaced;
  });
}

export const KEYS = KEY_FORMATS.flatMap(({ key, word }) => [
  word ? `(^|[^A-Za-z0-9])${key}` : key,
  inUtf16(key),
]).join("|");

const ANY_KEY = new RegExp(KEYS);
const holdsKey = (text: string) => ANY_KEY.test(text);

/**
 * Refuse a tree about to be committed, or just committed, while a file in it holds a key, or nobody
 * could tell; with `only`, look at just those files. `--text`: a project's own `.gitattributes` can call any file binary, and a file git
 * takes for binary holds a key as well as another.
 */
export async function refuseKeys(
  exec: Exec,
  dir: string,
  tree: string,
  where: "folder" | "commit",
  only?: string[],
): Promise<void> {
  if (only?.length === 0) return;
  const search = ["--literal-pathspecs", "grep"];
  const how = ["-z", "-l", "--text", "--no-textconv", "-E", "-e", KEYS, tree];
  const result = await runGit(exec, dir, [...search, ...how, "--", ...(only ?? [])], {
    maxOutput: LIST_MAX,
    timeoutMs: 120_000,
  });
  // Git says 1 when nothing matches.
  if (result.code !== 0 && result.code !== 1) {
    throw new ServiceError(502, "git_failed", reasonOf(result));
  }
  const found = result.stdout.split("\0").filter(Boolean);
  refuse(
    // Named `<tree>:<file>`.
    found.map((name) => name.slice(tree.length + 1)),
    PLACE[where],
    `They hold what looks like a private key or an access token. ${where === "commit" ? AMEND : "Take it out, then try again. Nothing was committed."}`,
  );
  await refuseStored(exec, dir, await blobsIn(exec, dir, tree, only), holdsKey);
}

/**
 * What pushing `commit` publishes: its files, checked for secrets together with every file that
 * was ever there on the way to it, every line that was ever in one, and every commit's message,
 * since a push publishes the history too. `own` reads the project's objects, which are what the
 * push sends; its folder is only looked at for what a filter would do.
 */
export async function readOutgoing(
  own: Borrowed,
  project: { exec: Exec; dir: string },
  commit: string,
  home: string,
): Promise<{ files: string[] }> {
  const { exec, dir } = own;
  // `-m`: also what a merge commit itself added.
  const log = ["log", "-z", "-m", "--format=", "--no-renames", "--no-ext-diff", "--no-textconv"];
  // As it was written: a commit can claim any encoding for its message.
  const messages = ["log", "-z", "--encoding=none", "--format=%h", "-E", `--grep=${KEYS}`, commit];
  const [files, versions, withKeys, saying] = await Promise.all([
    gitPaths(exec, dir, ["ls-tree", "-r", "-z", "--name-only", commit]),
    blobsOnTheWay(exec, dir, log, commit),
    gitPaths(exec, dir, [...log, "--text", "--name-only", `-G${KEYS}`, commit]),
    gitPaths(exec, dir, messages),
  ]);
  const outgoing = new Set(files);
  const ever = new Set([...files, ...versions.map((version) => version.path)]);
  const located = await locate(project.dir, [...ever]);
  await refuseSecretNames(located, home, "history");
  refuse(
    [...new Set(withKeys)],
    PLACE.history,
    "They hold, or once held, what looks like a private key or an access token, and pushing would publish it. Replace that key where it was issued, take it out of the history, then try again. Nothing was created or pushed.",
  );
  refuse(
    saying,
    "the messages of these commits hold what looks like a private key or an access token",
    "Pushing would publish it. Replace that key where it was issued, reword those commits, then try again. Nothing was created or pushed.",
  );
  await refuseFiltered(
    project.exec,
    project.dir,
    located.filter((file) => outgoing.has(file.path)),
  );
  await refuseStored(exec, dir, versions, holdsKey);
  return { files };
}
