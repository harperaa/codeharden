import { readdirSync } from "node:fs";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import type { Exec } from "../exec";
import { type BorrowedExec, git, gitLine } from "./setup-git";

/**
 * Git for checking and pushing a project's commits (§10.1), from an empty bare repository of
 * CodeDen's own, made for a moment, that borrows the project's objects. A project's git settings
 * and hooks are files in it, which its agents can write, and they can send a push elsewhere or run
 * programs on the way (`core.sshCommand`, `url.*.pushInsteadOf`, `http.proxy`, `pre-push`). None of
 * that takes part here, now or in a later version of git, because it isn't there. What the person
 * set up for all their projects applies as ever: their proxy, sign-in, ssh and hooks.
 *
 * It only reads the project. The project's objects are an alternate, which git never writes to or
 * cleans: this repository knows none of the project's branches, so to git everything in there is
 * unused, and a clean-up with access to it would delete it. Never point `GIT_OBJECT_DIRECTORY` at a
 * project, and never commit in here: that starts one.
 */

/** In CodeDen's home, for what is only needed for a moment. */
const FOLDER = "setup-git";

/** What something holds on to is left for the next start. */
const remove = (folder: string) =>
  rm(folder, { recursive: true, force: true, maxRetries: 5 }).catch(() => {});

/** Removes what a server that was cut off left; one that is made meanwhile is in use. */
export function removeLeftovers(home: string): void {
  let left: string[] = [];
  try {
    left = readdirSync(join(home, FOLDER));
  } catch {
    // Nothing was ever there.
  }
  for (const name of left) void remove(join(home, FOLDER, name));
}

/** Runs with a folder of its own, which is removed after it. */
export async function inTemporary<T>(home: string, run: (folder: string) => Promise<T>) {
  await mkdir(join(home, FOLDER), { recursive: true });
  const folder = await mkdtemp(join(home, FOLDER, "own-"));
  try {
    return await run(folder);
  } finally {
    await remove(folder);
  }
}

/** The borrowing repository: its folder, and git that works in it. */
export interface Borrowed {
  dir: string;
  exec: BorrowedExec;
}

/** `project`: the folder of a repository of its own (`ownRepository`). */
export function borrow<T>(
  exec: Exec,
  project: string,
  home: string,
  run: (own: Borrowed) => Promise<T>,
): Promise<T> {
  return inTemporary(home, async (dir) => {
    const [objects, format, refs, settings] = await Promise.all([
      git(exec, project, ["rev-parse", "--git-path", "objects"]),
      git(exec, project, ["rev-parse", "--show-object-format"]),
      gitLine(exec, project, ["rev-parse", "--show-ref-format"]),
      personsSettings(exec, project),
    ]);
    // The person's defaults for new repositories can be others. An older git only knows one kind
    // of refs, and says the question back.
    const formats = [`--object-format=${format.trim()}`];
    if (refs === "files" || refs === "reftable") formats.push(`--ref-format=${refs}`);
    await git(exec, dir, ["init", "--quiet", "--bare", "--template=", ...formats]);
    await mkdir(join(dir, "objects", "info"), { recursive: true });
    const alternate = resolve(project, objects.trim()).replaceAll("\\", "/");
    await writeFile(join(dir, "objects", "info", "alternates"), `${alternate}\n`);
    await writeFile(join(dir, "persons"), settings);
    await writeFile(join(dir, "none"), "");
    const env = {
      GIT_DIR: dir,
      GIT_CONFIG_GLOBAL: join(dir, "persons"),
      GIT_CONFIG_SYSTEM: join(dir, "none"),
    };
    const inOwn: Exec = (command, args, opts) =>
      exec(command, args, { ...opts, env: { ...opts?.env, ...env } });
    return run({ dir, exec: Object.assign(inOwn, { isBorrowed: true as const }) });
  });
}

/**
 * The person's own settings exactly as they apply in the project, in the same order: some only do
 * in certain folders (`includeIf "gitdir:~/work/"`, often another ssh key or proxy).
 */
async function personsSettings(exec: Exec, project: string): Promise<string> {
  const said = await git(exec, project, ["config", "--list", "--show-scope", "-z"]);
  // Each as `<scope>`, then `<name>\n<value>`, or the name alone for one that is just on.
  const parts = said.split("\0");
  let settings = "";
  for (let at = 0; at + 1 < parts.length; at += 2) {
    const [scope, setting = ""] = [parts[at], parts[at + 1]];
    if (scope !== "global" && scope !== "system") continue;
    // What it includes is in the list already.
    if (/^include(if)?\./i.test(setting)) continue;
    const end = setting.indexOf("\n");
    settings += written(
      end < 0 ? setting : setting.slice(0, end),
      end < 0 ? null : setting.slice(end + 1),
    );
  }
  return settings;
}

/** One setting as git's config file has it. */
function written(name: string, value: string | null): string {
  const [first, last] = [name.indexOf("."), name.lastIndexOf(".")];
  const quoted = (text: string) => `"${text.replace(/[\\"]/g, "\\$&").replaceAll("\n", "\\n")}"`;
  const part = first === last ? "" : ` ${quoted(name.slice(first + 1, last))}`;
  const is = value === null ? "" : ` = ${quoted(value)}`;
  return `[${name.slice(0, first)}${part}]\n\t${name.slice(last + 1)}${is}\n`;
}
