/**
 * CodeHarden: how the temp folder the runner makes in a session's worktree is recognised (#235).
 *
 * The runner writes the marker only when it makes the folder (`apps/runner/src/harden/session-temp.ts`),
 * so a folder with this name that a person or the project made never carries it. A worktree's cleanup
 * and an Upstash Box backup (`apps/server/src/harden/box-session-temp.ts`) leave out only a marked one.
 */

/** The folder's name, at the root of the session's checkout. */
export const HARDEN_SESSION_TEMP_NAME = ".tmp";

/** The marker: the whole text of the folder's own `.gitignore`, compared byte for byte. */
export const HARDEN_SESSION_TEMP_MARKER =
  "# CodeHarden: this session's temp folder. Git ignores everything in it, this file too.\n*\n";
