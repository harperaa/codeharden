import { type Session, Settings } from "@codeden/contracts";
import { readJsonFile, writeJsonFile } from "../json-file";

/**
 * CodeHarden's worktree cleanup rules, where they are stricter than upstream's
 * (`docs/harden/UPSTREAM-DEVIATIONS.md`).
 *
 * - An upgrade keeps the user's own cleanup settings. When the settings schema carries a
 *   `worktrees.policy` version, a settings file written before it has its `cleanup` and
 *   `afterDays` kept as they are (the values it had in effect when absent: on, 7 days) and is
 *   marked with the current policy, so loading it changes neither.
 * - The automatic sweep never removes the worktree of a session whose pull request is open or a
 *   draft, unless the session is archived.
 */

/** What an install had in effect before the settings carried a cleanup policy. */
export const HARDEN_WORKTREE_SETTINGS_BEFORE_POLICY = { cleanup: true, afterDays: 7 } as const;

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/** The `worktrees.policy` version the settings schema writes, or null when it has none. */
function currentPolicy(): unknown {
  const worktrees: Record<string, unknown> = Settings.parse({}).worktrees;
  return "policy" in worktrees ? worktrees.policy : null;
}

/**
 * Run before the settings file is loaded. Marks a settings file from before the cleanup policy
 * with the current policy while keeping its `cleanup` and `afterDays`, so loading it keeps them.
 * Does nothing when the schema has no policy, the file is missing or unreadable, it fails the
 * schema (the store keeps a copy of it as it was, then resets), or it already carries the current
 * policy. Values that are present are never changed.
 */
export function hardenKeepWorktreeSettings(file: string): void {
  const policy = currentPolicy();
  if (policy === null) return;
  const raw = readJsonFile(file);
  if (!isObject(raw)) return;
  const stored = raw.worktrees;
  if (stored !== undefined && !isObject(stored)) return;
  if (stored?.policy === policy) return;
  const worktrees = {
    ...stored,
    cleanup: stored?.cleanup ?? HARDEN_WORKTREE_SETTINGS_BEFORE_POLICY.cleanup,
    afterDays: stored?.afterDays ?? HARDEN_WORKTREE_SETTINGS_BEFORE_POLICY.afterDays,
    policy,
  };
  const next = { ...raw, worktrees };
  // A file the schema refuses is the store's to back up and reset: leave it exactly as it is.
  if (!Settings.safeParse(next).success) return;
  writeJsonFile(file, next);
}

/**
 * Whether the automatic sweep must keep this session's worktree whatever else says it is due: its
 * pull request is open or a draft and the session isn't archived.
 */
export function hardenKeepsWorktree(session: Pick<Session, "archivedAt" | "pr">): boolean {
  if (session.archivedAt) return false;
  return session.pr?.state === "open" || session.pr?.state === "draft";
}
