import { z } from "zod";
import { GitCredential } from "./runner/workspace-fs";

/**
 * The push of a sandbox's runner (`docs/codeharden-cloud-sandboxes.md` §9.5, review fixes 2).
 * The server never sends a sandbox's runner upstream's `git.push`: the push rule turns an
 * allowed one into `harden.git.push`, which names everything itself, so nothing an agent wrote
 * into the clone decides where it goes.
 * - `url` is the project's own URL as the server cloned it, pushed to literally (never a remote's
 *   name, so no `remote.origin.*` key, `pushurl`, push mapping, mirror or rewrite applies);
 * - `branch` is the session's own branch as the server assigned it; the refspec is always
 *   `<commit>:refs/heads/<branch>`, so git applies no mapping of its own (`push.default`,
 *   `remote.<name>.push`, `branch.<name>.merge`);
 * - the runner pushes from a throwaway git folder with an empty configuration that borrows the
 *   clone's objects, so no configuration, include, hook, credential helper, proxy or certificate
 *   setting of the clone's (or of the sandbox user's) is read for it.
 */

/** A plain branch name: no refspec, option, revision syntax or `..`; at most 255 characters. */
export const HardenPushBranch = z
  .string()
  .min(1)
  .max(255)
  // Not starting with a dot, which git refuses anyway (review of C7, M9).
  .regex(/^[A-Za-z0-9_][A-Za-z0-9._/-]*$/)
  .refine(
    (b) =>
      !b.includes("..") &&
      !b.includes("//") &&
      !b.endsWith("/") &&
      !b.endsWith(".") &&
      !b.endsWith(".lock") &&
      !b.includes("/.") &&
      !/^refs\//i.test(b) &&
      b !== "HEAD",
    "not a plain branch name",
  );

/** An `https://` (or, for tests and a broker on this computer, `file://`) URL; never an option. */
export const HardenPushUrl = z
  .string()
  .min(1)
  .max(4096)
  .regex(/^(https:\/\/|file:\/\/)[^\s]+$/);

/** A full commit id: SHA-1 (40) or SHA-256 (64), lower-case hex. */
export const HardenCommitId = z.string().regex(/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/);

export const HardenGitPushCommand = z.object({
  name: z.literal("harden.git.push"),
  /** The session's clone, where the commit is read from (its objects are borrowed). */
  cwd: z.string().min(1).max(4096),
  url: HardenPushUrl,
  /** The session's own branch: both the clone's branch that is pushed and the remote's ref. */
  branch: HardenPushBranch,
  /** Record the pushed branch as the clone's upstream afterwards (as `-u` would). Default true. */
  setUpstream: z.boolean().optional(),
  /** The credential for this push only (`docs/remote-runners.md` §9.2). */
  credential: GitCredential.optional(),
  /**
   * The push's hard cap (final review, I-A): its git process is killed past it, and the server
   * removes the token's rule at the proxy then whatever the runner says. Sized to the push
   * (`hardenPushWindowMs`); left out, the runner's own 5 minutes.
   */
  timeoutMs: z.int().min(1_000).max(300_000).optional(),
  /**
   * The commit to push, as the runner's `harden.git.inspect` read it for the branch (F2): the
   * server knows what the push sets the branch to before the window opens, and the ref watch
   * attributes that change to this session. The runner refuses one that isn't a commit in the
   * clone. Left out, the branch's commit when the push starts.
   */
  commit: HardenCommitId.optional(),
});
export type HardenGitPushCommand = z.infer<typeof HardenGitPushCommand>;

/** The shortest a push's window is: connecting, `info/refs` and a small pack. */
export const HARDEN_PUSH_WINDOW_MIN_MS = 20_000;
/** The longest a push's window is, however big the push. */
export const HARDEN_PUSH_WINDOW_MAX_MS = 300_000;
/** The window for a push whose size the runner couldn't tell. */
export const HARDEN_PUSH_WINDOW_UNKNOWN_MS = 120_000;

/**
 * How long a push of `bytes` (the objects the remote doesn't have yet, as the clone stores them)
 * may keep the token's rule at the proxy live (final review, I-A): 20 s, plus a second for every
 * 512 KiB, at most 5 minutes; 2 minutes when the size isn't known.
 */
export function hardenPushWindowMs(bytes: number | null): number {
  if (bytes === null || !Number.isFinite(bytes) || bytes < 0) return HARDEN_PUSH_WINDOW_UNKNOWN_MS;
  const ms = HARDEN_PUSH_WINDOW_MIN_MS + Math.ceil(bytes / (512 * 1024)) * 1000;
  return Math.min(HARDEN_PUSH_WINDOW_MAX_MS, ms);
}

/** Its result has upstream's `git.push` shape, so the caller of `git.push` reads it unchanged. */
export const HardenGitPushResult = z.object({ remote: z.string(), branch: z.string() });
