import { devNull } from "node:os";
import type { RunnerCommandOf, RunnerCommandResult } from "@codeden/contracts";
import { git, gitText } from "../git/exec";

/**
 * `harden.git.fetchPr` (`harden-verification-fetch.ts`): a fork's pull request head, fetched from
 * the base repository's `refs/pull/<number>/head` into the session's clone, and the reviewer's
 * branch moved onto it only when it is exactly the run's head. Every git process here runs with
 * no hook of the repository's, no file-system monitor, no submodule and no `ext::` transport, and
 * the fetch goes to the URL the server named, never to whatever the clone's `origin` now says.
 */
const SAFE = [
  "-c",
  `core.hooksPath=${devNull}`,
  "-c",
  "core.fsmonitor=false",
  "-c",
  "protocol.ext.allow=never",
  "-c",
  "submodule.recurse=false",
];

const FETCH_TIMEOUT_MS = 10 * 60_000;

export async function hardenFetchPr(
  command: RunnerCommandOf<"harden.git.fetchPr">,
): Promise<RunnerCommandResult<"harden.git.fetchPr">> {
  const { cwd, url, number, sha, branch } = command;
  const ref = `refs/harden-verify/pr-${number}`;
  try {
    await git(
      cwd,
      [
        ...SAFE,
        "-c",
        "credential.helper=",
        "fetch",
        "--quiet",
        "--no-tags",
        "--no-recurse-submodules",
        "--",
        url,
        `+refs/pull/${number}/head:${ref}`,
      ],
      // No credential (see the contract): `credential.helper=` keeps any stored one out too.
      { timeoutMs: FETCH_TIMEOUT_MS },
    );
  } catch (error) {
    const why = error instanceof Error ? error.message : String(error);
    return { commit: null, checkedOut: false, detail: `fetch failed: ${why}`.slice(0, 500) };
  }
  const commit = await gitText(cwd, [
    ...SAFE,
    "rev-parse",
    "--verify",
    "--quiet",
    `${ref}^{commit}`,
  ]).catch(() => "");
  if (!commit) return { commit: null, checkedOut: false, detail: `${ref} has no commit` };
  if (commit !== sha) {
    return {
      commit,
      checkedOut: false,
      detail: `the pull request's head is ${commit}, not ${sha}`,
    };
  }
  await git(cwd, [...SAFE, "checkout", "-q", "--no-track", "-B", branch, sha]);
  return { commit, checkedOut: true, detail: null };
}
