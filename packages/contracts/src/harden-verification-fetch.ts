import { z } from "zod";

/** A full commit id (sha-1), as GitHub names a pull request's head. */
const CommitSha = z.string().regex(/^[0-9a-f]{40}$/);

/**
 * `harden.git.fetchPr`: verification's outside reviewer of a pull request whose head is in a
 * fork (`docs/codeharden-verification-mode.md`). The base repository publishes every pull
 * request's head as `refs/pull/<number>/head`; the session's runner fetches that ref from `url`
 * into `refs/harden-verify/pr-<number>` of the session's clone (`cwd`), and only when it is
 * exactly `sha` moves the reviewer's own `branch` onto it. Nothing of the head is run: no hook of
 * the repository's (an empty hooks path), no submodule, no `ext::` transport. `commit` is what
 * the ref read as (null when the fetch failed), so the server compares it again itself.
 *
 * It carries no credential: a sandbox's brokered GitHub token goes only with the commands the
 * token broker knows how to carry (`workspace.prepare`, `harden.git.push`). A public
 * repository's pull request refs are read without one; a private repository's fetch fails, and a
 * person reviews.
 */
export const HardenVerificationRunnerCommands = [
  z.object({
    name: z.literal("harden.git.fetchPr"),
    cwd: z.string(),
    /** The base repository's clone URL (the server's `GitBroker.cloneUrl`), never a fork's. */
    url: z.string().min(1).max(2048),
    number: z.number().int().positive(),
    sha: CommitSha,
    /** The reviewer's own branch, checked out at `sha`. */
    branch: z.string().min(1).max(255),
  }),
] as const;

/** Its result. */
export const HardenVerificationRunnerCommandResults = {
  "harden.git.fetchPr": z.object({
    /** The fetched ref's commit; null when the ref couldn't be fetched or read. */
    commit: z.string().max(64).nullable(),
    /** True when `branch` is now checked out at `sha`. */
    checkedOut: z.boolean(),
    /** Why not, without any credential; null when checked out. */
    detail: z.string().max(500).nullable(),
  }),
} as const;
