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
});
export type HardenGitPushCommand = z.infer<typeof HardenGitPushCommand>;

/** Its result has upstream's `git.push` shape, so the caller of `git.push` reads it unchanged. */
export const HardenGitPushResult = z.object({ remote: z.string(), branch: z.string() });
