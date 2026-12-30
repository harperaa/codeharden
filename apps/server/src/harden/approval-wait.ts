import {
  agentEventToNewEvent,
  type ItemRecord,
  type RespondRequest,
  type Session,
} from "@codeden/contracts";
import type { EventStore } from "../events/store";
import { conflict } from "../services/errors";
import type { InboxService } from "../services/inbox-service";
import { runnerErrorCode } from "../services/runner-port";
import { type Answerer, formatAnswers } from "../services/sessions/questions";
import type { SessionRepo } from "../services/sessions/repo";

/**
 * How long an approval of a session nobody watches waits before it is denied, or null: it waits
 * as long as its session is alive. Upstream denies it after 30 minutes, so an approval given
 * later changed nothing and the work had to be asked for again. A dark factory's approvals are
 * still denied at once (`services/factory/unattended.ts`).
 *
 * The request itself can wait: every adapter keeps it in its `ApprovalBroker` until it is
 * answered, its turn is stopped or its agent goes away, with no time limit of its own.
 */
export const HARDEN_UNWATCHED_APPROVAL_WAIT_MS: number | null = null;

/** The runner no longer holds the request: its agent went away (a restart) before the answer. */
const REQUEST_GONE = new Set(["unknown_request", "unknown_session"]);
/** A session that takes no late answer: it was ended, or never started. */
const NOT_ALIVE = new Set<Session["status"]>(["created", "queued", "completed", "stopped"]);

export interface LateAnswerDeps {
  repo: SessionRepo;
  inbox: InboxService;
  store: EventStore;
  /** Sends the agent a message, queued behind a running turn; it resumes a session at rest. */
  send: (sessionId: string, text: string, by: Answerer) => Promise<unknown>;
}

/**
 * An answer whose request is gone from the runner (`SessionService.respond`): true when it was
 * recorded on its card and sent to the agent as a message, which resumes the session. False
 * leaves the runner's error to the caller: another error, a session that ended, a request
 * nobody knows, or an MCP server's form, whose answers are data for that server and not a message.
 *
 * An approval given this way is told to the agent and never applied to a new call: when the
 * agent repeats the action, the permission rules read it again like any other.
 */
export async function hardenLateAnswer(
  deps: LateAnswerDeps,
  sessionId: string,
  req: RespondRequest,
  by: Answerer,
  error: unknown,
): Promise<boolean> {
  if (!REQUEST_GONE.has(runnerErrorCode(error) ?? "") || req.response.kind === "cancel") {
    return false;
  }
  const session = deps.repo.get(sessionId);
  if (session.archivedAt || NOT_ALIVE.has(session.status)) return false;
  const record = requestOf(deps, sessionId, req.requestId);
  if (!record) return false;
  const text = settle(deps, record, req, by);
  if (!text) return false;
  await deps.send(sessionId, text, by);
  return true;
}

/** The transcript item of a request, found through the inbox item that mirrors it. */
function requestOf(
  deps: Pick<LateAnswerDeps, "repo" | "inbox">,
  sessionId: string,
  requestId: string,
): ItemRecord | undefined {
  const mirrored = (["open", "dismissed", "resolved"] as const)
    .flatMap((status) => deps.inbox.list({ sessionId, status }))
    .find((i) => i.requestId === requestId);
  return mirrored?.itemId ? deps.repo.item(sessionId, mirrored.itemId) : undefined;
}

/** Record the answer on the card, once, and say it in words; undefined when it doesn't fit. */
function settle(
  deps: Pick<LateAnswerDeps, "store">,
  record: ItemRecord,
  req: RespondRequest,
  by: Answerer,
): string | undefined {
  const { item } = record;
  const { response } = req;
  const put = (next: ItemRecord["item"]) =>
    deps.store.append([
      agentEventToNewEvent(record.sessionId, {
        type: "item.completed",
        threadId: record.threadId,
        turnId: record.turnId,
        item: next,
      }),
    ]);
  if (item.kind === "approval_request" && response.kind === "approval") {
    if (item.decision) throw conflict("The approval was already answered", "answered");
    const denied = response.decision === "deny";
    put({
      ...item,
      status: denied ? "declined" : "completed",
      decision: response.decision,
      decidedBy: response.decidedBy ?? "user",
    });
    return approvalText(item.title, item.command, denied, response.message);
  }
  if (item.kind === "user_question" && response.kind === "answer" && !item.mcpServer) {
    if (item.answers) throw conflict("The question was already answered", "answered");
    put({ ...item, status: "completed", answers: response.answers, decidedBy: by });
    return `Answer to your earlier question:\n${formatAnswers(item, response.answers)}`;
  }
  return undefined;
}

function approvalText(
  title: string,
  command: string | undefined,
  denied: boolean,
  message: string | undefined,
): string {
  const what = command ? `${title}\n$ ${command}` : title;
  const note = message ? `\n\nTheir note: ${message}` : "";
  return denied
    ? `Your earlier approval request was denied:\n${what}${note}\n\nDon't do it. Carry on without it, or say what you can't finish and why.`
    : `Your earlier approval request was approved, after the turn that asked for it had ended:\n${what}${note}\n\nIf it is still needed, do it now and carry on. You may be asked to confirm it once more, because the approval belonged to the earlier request.`;
}
