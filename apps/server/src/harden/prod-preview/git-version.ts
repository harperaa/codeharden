import { delimiter, dirname, isAbsolute } from "node:path";
import type { GroupExec } from "./group-exec";

/**
 * The git Prod preview's checks need (`docs/codeharden-prod-preview.md`, "Where the base comes
 * from"). Older git ignores `GIT_NO_LAZY_FETCH` (2.45 and later honour it), and before 2.45.1 an
 * `upload-pack` started in the session's repository could still fetch a missing object through
 * that repository's own settings. So a check runs only with git 2.45.1 or newer; a version that
 * can't be read counts as older.
 */

/** The oldest git a check runs with. */
export const MIN_GIT_VERSION = [2, 45, 1] as const;

/** A version as git prints it: its numbers, and whether it is a release candidate of them. */
export interface GitVersion {
  numbers: [number, number, number];
  candidate: boolean;
  /** As printed, for the message (`2.39.5 (Apple Git-154)`). */
  text: string;
}

/**
 * The version in `git --version`'s output, or null when there is none. Takes `git version 2.45.1`,
 * a platform's suffix (`2.39.5 (Apple Git-154)`, `2.45.1.windows.1`, `2.45.1.vfs.0.0`) and a
 * release candidate (`2.46.0-rc1`, `2.46.0.rc1`).
 */
export function parseGitVersion(output: string): GitVersion | null {
  const line = output.split("\n")[0]?.trim() ?? "";
  const match = /^git version (\d+)\.(\d+)(?:\.(\d+))?(.*)$/.exec(line);
  if (!match) return null;
  const numbers = [Number(match[1]), Number(match[2]), Number(match[3] ?? 0)] as [
    number,
    number,
    number,
  ];
  if (numbers.some((n) => !Number.isSafeInteger(n))) return null;
  const rest = match[4] ?? "";
  return {
    numbers,
    candidate: /^[.-]rc\d*/i.test(rest),
    text: line.slice("git version ".length),
  };
}

/** True for 2.45.1 and later; a release candidate counts as before its own version. */
export function isSupportedGitVersion(version: GitVersion): boolean {
  for (let i = 0; i < 3; i++) {
    const have = version.numbers[i] ?? 0;
    const need = MIN_GIT_VERSION[i] ?? 0;
    if (have !== need) return have > need;
  }
  return !version.candidate;
}

/** What the dialog says when git is too old, or its version couldn't be read. */
export function gitTooOldMessage(version: GitVersion | null): string {
  const have = version ? `git ${version.text}` : "a git whose version couldn't be read";
  return `Prod preview needs git ${MIN_GIT_VERSION.join(".")} or newer, and this computer has ${have}. Update git, then restart the app.`;
}

/** The git a check runs with: its `PATH`, or why it can't be used. */
export type GitSupport = { path: string; refusal: null } | { path: null; refusal: string };

/** One answer per exec and `PATH`, for the app's lifetime (git is read once). */
const answers = new WeakMap<GroupExec, Map<string, Promise<GitSupport>>>();

/**
 * Where git is and whether it is new enough, read once (`git --version`) and kept. The `PATH` of
 * a check's git is git's own folder and the system's, nothing else of the app's: git finds its own
 * programs (`git-remote-https`, `upload-pack`) in its own folders; the shell it starts for
 * `UPLOAD_PACK` and the app's credential helper needs `sh` and `echo`.
 */
export function gitSupport(exec: GroupExec, base: NodeJS.ProcessEnv): Promise<GitSupport> {
  const key = base.PATH ?? "";
  let byPath = answers.get(exec);
  if (!byPath) {
    byPath = new Map();
    answers.set(exec, byPath);
  }
  let answer = byPath.get(key);
  if (!answer) {
    answer = readGitSupport(exec, key);
    byPath.set(key, answer);
  }
  return answer;
}

async function readGitSupport(exec: GroupExec, path: string): Promise<GitSupport> {
  const found = await exec("git", ["--version"], { timeoutMs: 15_000, env: { PATH: path } });
  if (found.code !== 0 || !found.path || !isAbsolute(found.path)) {
    return {
      path: null,
      refusal: `Prod preview needs git ${MIN_GIT_VERSION.join(".")} or newer, and git couldn't be found. Install it, then restart the app.`,
    };
  }
  const version = parseGitVersion(found.stdout);
  if (!version || !isSupportedGitVersion(version)) {
    return { path: null, refusal: gitTooOldMessage(version) };
  }
  return { path: [dirname(found.path), "/usr/bin", "/bin"].join(delimiter), refusal: null };
}
