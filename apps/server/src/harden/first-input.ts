/**
 * A start's first message, kept until the runner took it (#224). Upstream holds it only in the
 * start's own call (`LaunchOptions.input`), and in `pending.input` once the start was refused and
 * queued. A server that restarts in the middle of a first start that was never refused loses it,
 * so the session launched again by "Retry waiting sessions" or at server start would come up
 * idle, without its brief. It is kept in the start metadata (`hardenFirstInput`) when the start
 * begins and dropped once the runner opened the session with it.
 *
 * A session that has had a turn got it already (a start that timed out after the runner took
 * it), so it is never handed over again then.
 */
import type { UserInput } from "@codeden/contracts";
import type { SessionRepo, StoredStartMeta } from "../services/sessions/repo";

type Repo = Pick<SessionRepo, "find" | "setStartMeta" | "turnCount">;
type WithFirstInput = StoredStartMeta & { hardenFirstInput?: UserInput | null };

const kept = (repo: Repo, sessionId: string) =>
  (repo.find(sessionId)?.startMeta as WithFirstInput | null | undefined)?.hardenFirstInput ?? null;

/** Keep the first message of a start that is beginning (after its metadata exists). */
export function hardenKeepFirstInput(repo: Repo, sessionId: string, input?: UserInput): void {
  if (!input || !repo.find(sessionId)?.startMeta) return;
  repo.setStartMeta(sessionId, (m) => Object.assign({}, m, { hardenFirstInput: input }));
}

/** The runner opened the session with it: it is never handed over again. */
export function hardenFirstInputDelivered(repo: Repo, sessionId: string): void {
  if (!kept(repo, sessionId)) return;
  repo.setStartMeta(sessionId, (m) => Object.assign({}, m, { hardenFirstInput: null }));
}

/**
 * The message a session launched again must start with: the queued one, else the kept first
 * one; none once the session has had a turn.
 */
export function hardenRelaunchInput(repo: Repo, sessionId: string): UserInput | undefined {
  if (repo.turnCount(sessionId) > 0) {
    hardenFirstInputDelivered(repo, sessionId);
    return undefined;
  }
  return repo.find(sessionId)?.startMeta?.pending?.input ?? kept(repo, sessionId) ?? undefined;
}
