/**
 * The branch a sandbox session's clone is on, as the server assigned it (review fixes 2, F10).
 * Upstream stored whatever the sandbox's runner reported after the clone as `session.branch`,
 * and the push rule took that as "the session's own branch". A runner in a sandbox shares it with
 * the agent, so its report isn't trusted: one call site in `services/sessions/clone-workspace.ts`
 * records the branch the server asked for instead, and when the runner reported another one, that
 * session's pushes are refused with the reason (`push-guard.ts`).
 *
 * The refusals are kept in this process's memory, by session id (ids are unique across servers,
 * so tests with several servers don't share one). After a restart a session's pushes still go to
 * the server's branch name only, as that is what `session.branch` holds; the push itself is
 * `<commit>:refs/heads/<that name>` (`harden.git.push`).
 */

const MISMATCHES = new Map<string, string>();

/**
 * The branch to record for a clone the runner just prepared: the one the server asked for. When
 * the runner reported a different one (or the server named none and the runner chose), that is
 * noted for the push rule, and `log` says so.
 */
export function hardenClonedBranch(
  sessionId: string,
  assigned: string | null | undefined,
  reported: string | null,
  log?: (message: string) => void,
): string | null {
  if (!assigned) {
    MISMATCHES.set(
      sessionId,
      `the server named no branch for this session, and the sandbox's runner chose ${reported ?? "none"}`,
    );
    log?.(`sandboxes: session ${sessionId}: no branch was assigned; its pushes are refused`);
    return reported;
  }
  if (reported !== assigned) {
    MISMATCHES.set(
      sessionId,
      `the sandbox's runner reported the branch ${reported ?? "(none)"}, not ${assigned}, which the server assigned this session`,
    );
    log?.(
      `sandboxes: session ${sessionId}: the runner reported ${reported ?? "no branch"}, not ${assigned}; its pushes are refused`,
    );
    return assigned;
  }
  MISMATCHES.delete(sessionId);
  return assigned;
}

/** Why this session's branch isn't trusted for a push, or null. */
export function sessionBranchProblem(sessionId: string): string | null {
  return MISMATCHES.get(sessionId) ?? null;
}
