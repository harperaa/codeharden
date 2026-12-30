import { createHash } from "node:crypto";
import {
  checksOf,
  isLocalGitProject,
  type LocalChange,
  type LocalCheckRun,
  type Project,
  type ProjectConfigFile,
  parseProjectConfig,
} from "@codeden/contracts";
import type { Exec } from "../services/exec";
import { git } from "../services/factory/setup-git";
import { readProjectConfig } from "../services/projects/project-config";
import { FILE_START, HUNK_START } from "./patch-lines";

/**
 * CodeHarden's part of local work (docs/harden/UPSTREAM-DEVIATIONS.md, row 46): how a change's diff
 * is read, what identifies the change that was approved, and which checks it has to pass.
 */

/** What a file changed from and to, as `git diff --raw` lists it. */
export interface RawEntry {
  path: string;
  previousPath?: string;
  /** `:<old mode> <new mode> <old id> <new id> <status>` */
  entry: string;
}

/** A file that became a link, or the other way round: git writes its patch as two. */
const isTypeChange = ({ entry }: RawEntry) => entry.split(" ").at(-1)?.startsWith("T") ?? false;

/**
 * Each file's hunks out of `git diff --patch`, in the order of `files`; null for one without any.
 * No hunks at all when the patches aren't those of `files`, one for one.
 */
export function hardenPatches(patch: string, files: readonly RawEntry[]): (string | null)[] {
  const parts = patch.split(FILE_START).filter(Boolean);
  const expected = files.reduce((n, f) => n + (isTypeChange(f) ? 2 : 1), 0);
  if (parts.length !== expected) return [];
  let at = 0;
  return files.map((file) => {
    if (isTypeChange(file)) {
      at += 2;
      return null;
    }
    const part = parts[at++] ?? "";
    const start = part.search(HUNK_START);
    return start < 0 ? null : part.slice(start);
  });
}

/**
 * The fingerprint of a local change, which an approval holds for: every file's path, modes and
 * contents before and after, by git's own object ids. No text of a file is read for it.
 */
export function hardenChangeKey(files: readonly RawEntry[]): string {
  const rows = files.map((f) => JSON.stringify([f.path, f.previousPath ?? null, f.entry])).sort();
  return createHash("sha256").update(rows.join("\n")).digest("hex").slice(0, 24);
}

const CONFIG_MAX = 1024 * 1024;

/** `config` is null when the commit has no file, or one that can't be used: `problem` says why. */
export interface ConfigAt {
  config: ProjectConfigFile | null;
  problem: string | null;
}

/** The project's `.codeden/project.json` as it is in a commit. */
export async function hardenConfigAt(exec: Exec, dir: string, commit: string): Promise<ConfigAt> {
  const unusable = (why: string): ConfigAt => ({
    config: null,
    problem: `The project's checks can't be read: .codeden/project.json on its base branch ${why}. Correct it and commit it there; until then only a person merges.`,
  });
  const name = `${commit}:./.codeden/project.json`;
  const said = await git(exec, dir, ["cat-file", "--batch", "--follow-symlinks"], {
    input: `${name}\n`,
    maxOutput: CONFIG_MAX,
  });
  const end = said.indexOf("\n");
  const head = said.slice(0, end);
  if (/^[0-9a-f]+ blob \d+$/.test(head) && said.length < CONFIG_MAX) {
    const { config, problems } = parseProjectConfig(said.slice(end + 1));
    if (!config) return unusable(`isn't valid (${problems[0]})`);
    // A list under a misspelled name is no list.
    if (problems.length > 0 && checksOf(config).length === 0)
      return unusable(`has no checks (${problems.join("; ")})`);
    return { config, problem: null };
  }
  // "Missing" is also said of a file whose contents aren't on this computer.
  const listed = await git(exec, dir, ["ls-tree", "-z", commit, "--", ".codeden/project.json"]);
  if (head.endsWith(" missing") && listed === "") return { config: null, problem: null };
  return unusable("isn't an ordinary file, or is too large");
}

/** The checks a project's changes have to pass, as people see them. */
export async function hardenShownChecks(exec: Exec, project: Project): Promise<string[]> {
  const commands = (config: ProjectConfigFile | null) => checksOf(config).map((c) => c.command);
  if (!isLocalGitProject(project)) return commands(readProjectConfig(project.path));
  const base = `refs/heads/${project.defaultBranch ?? "main"}`;
  return hardenConfigAt(exec, project.path, base).then(
    ({ config }) => commands(config),
    () => [],
  );
}

type RunOf = (tree: string) => LocalCheckRun | undefined;

/** The finished run a change last had at this head, as it was asked for; undefined without any. */
export function hardenLastRun(
  change: LocalChange | undefined,
  headSha: string,
  runOf: RunOf,
): LocalCheckRun | undefined {
  const checked = change?.hardenChecked;
  if (checked?.headSha !== headSha) return undefined;
  return checked.trees.flatMap((tree) => runOf(tree) ?? []).at(-1);
}

/** The change with `tree` as the newest one its checks run on; null when it has it already. */
export function hardenWithChecked(
  change: LocalChange | undefined,
  headSha: string,
  tree: string,
  runOf: RunOf,
): LocalChange | null {
  if (!change) return null;
  const known = change.hardenChecked;
  if (known?.headSha === headSha && known.trees.at(-1) === tree) return null;
  const last = hardenLastRun(change, headSha, runOf)?.tree;
  const trees = last && last !== tree ? [last, tree] : [tree];
  return { ...change, hardenChecked: { headSha, trees } };
}
