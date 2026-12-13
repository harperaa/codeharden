import { agentEventToNewEvent, type ItemOf, type ItemRecord } from "@codeden/contracts";
import { and, eq, inArray } from "drizzle-orm";
import type { Db } from "../../db/client";
import { rowToItemRecord } from "../../db/rows";
import { items } from "../../db/schema";
import type { EventStore } from "../../events/store";
import type { InboxService } from "../../services/inbox-service";
import type { Answerer } from "../../services/sessions/questions";

/**
 * What a sandbox's stop and wake do to the session's open requests (the owner's rule of
 * 2026-11-28: a sandbox waiting more than a few minutes stops to save cost and resumes when
 * needed). Questions and approvals stay in the session and the inbox while it is stopped, and say
 * so; an answer to a question is recorded where it was asked before the sandbox wakes, so the
 * agent gets it with the resume instead of asking again.
 */
export interface SandboxRequests {
  /** The session's open approval or question with this request id. */
  find(sessionId: string, requestId: string): ItemRecord | undefined;
  /** Record a question's answers in its item (which closes its inbox item as answered). */
  answer(record: ItemRecord, answers: Record<string, string[]>, by: Answerer): void;
  /** The sandbox stopped to save cost: the session's open requests in the inbox say so. */
  stopped(sessionId: string): void;
}

/** What an approval's inbox item says while its sandbox is stopped. */
export const INBOX_STOPPED_APPROVAL =
  "The sandbox was stopped to save cost; answering wakes it, and the agent asks for this approval again once it runs.";
/** What a question's inbox item says while its sandbox is stopped. */
export const INBOX_STOPPED_QUESTION =
  "The sandbox was stopped to save cost; answering wakes it, and your answer goes to the agent with the resume.";

type QuestionItem = ItemOf<"user_question">;

export function sandboxRequests(deps: {
  db: Db;
  store: EventStore;
  inbox: InboxService;
}): SandboxRequests {
  return {
    find(sessionId, requestId) {
      return deps.db
        .select()
        .from(items)
        .where(
          and(
            eq(items.sessionId, sessionId),
            inArray(items.kind, ["approval_request", "user_question"]),
            eq(items.status, "in_progress"),
          ),
        )
        .all()
        .map(rowToItemRecord)
        .find(
          (r) =>
            (r.item.kind === "approval_request" || r.item.kind === "user_question") &&
            r.item.requestId === requestId,
        );
    },
    answer(record, answers, by) {
      const item = record.item as QuestionItem;
      deps.store.append([
        agentEventToNewEvent(record.sessionId, {
          type: "item.completed",
          threadId: record.threadId,
          turnId: record.turnId,
          item: { ...item, status: "completed", answers, decidedBy: by },
        }),
      ]);
      deps.inbox.closeForRequest(record.sessionId, item.requestId, { answers, decidedBy: by });
    },
    stopped(sessionId) {
      for (const open of deps.inbox.list({ sessionId })) {
        if (open.status !== "open" || (open.kind !== "approval" && open.kind !== "question")) {
          continue;
        }
        const note = open.kind === "approval" ? INBOX_STOPPED_APPROVAL : INBOX_STOPPED_QUESTION;
        if (open.body?.includes(note)) continue;
        deps.inbox.put({
          ...open,
          body: open.body ? `${open.body}\n\n${note}` : note,
          updatedAt: new Date().toISOString(),
        });
      }
    },
  };
}
