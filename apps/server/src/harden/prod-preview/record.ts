import { randomUUID } from "node:crypto";
import {
  agentEventToNewEvent,
  HARDEN_PROD_PREVIEW_NOTICE,
  type ProdPreviewCredentialsRecord,
} from "@codeden/contracts";
import type { EventStore } from "../../events/store";
import type { SessionRepo } from "../../services/sessions/repo";

/**
 * The event log's record of a prod preview started with your stored credentials: a notice item
 * in the session's latest turn, through the event log like the sandbox notes. When, from where,
 * the branch, the head and how many files differ; never a path, token or value. Returns false
 * when it couldn't be written (no turn yet, or the store refused): such a start is refused.
 */
export function recordCredentialsStart(
  deps: { store: Pick<EventStore, "append">; repo: Pick<SessionRepo, "find" | "rootTurnIds"> },
  sessionId: string,
  record: ProdPreviewCredentialsRecord,
): boolean {
  const session = deps.repo.find(sessionId)?.session;
  const turnId = session ? deps.repo.rootTurnIds(session).at(-1) : undefined;
  if (!session?.rootThreadId || !turnId) return false;
  const short = record.head.slice(0, 7);
  const files = record.changedFiles === null ? "an unknown number of" : String(record.changedFiles);
  try {
    deps.store.append([
      agentEventToNewEvent(sessionId, {
        type: "item.completed",
        threadId: session.rootThreadId,
        turnId,
        item: {
          id: `harden-prod-preview-${randomUUID()}`,
          kind: "notice",
          status: "completed",
          level: "warning",
          code: HARDEN_PROD_PREVIEW_NOTICE,
          message: `Prod preview started on this computer with your stored credentials: ${record.branch ?? "a detached head"} at ${short}, ${files} changed files${record.protectedAcknowledged ? ", protected files acknowledged" : ""}.`,
          data: record,
        },
      }),
    ]);
    return true;
  } catch {
    return false;
  }
}
