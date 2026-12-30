import type { ItemOf, UserRequestRef } from "@codeden/contracts";
import { and, eq } from "drizzle-orm";
import type { Db } from "../../db/client";
import { items, turns } from "../../db/schema";
import type { EventStore } from "../../events/store";
import { errorMessage } from "../errors";
import type { SessionRepo } from "../sessions/repo";
import type { LoopGuard, MessageOrigin } from "./loop-guard";

export interface UserRequestsDeps {
  db: Db;
  store: EventStore;
  repo: Pick<SessionRepo, "find">;
  loops: Pick<LoopGuard, "humanLed" | "askedFor">;
  log?: (message: string) => void;
}

/**
 * Whose idea an issue was (§13, the Den). The user asks a project's PM for something, and the PM
 * files the issue (`create_issue`): `behind` finds their message in the PM's own chat. Or they ask
 * the orchestrator, which passes it on (`message_pm`, `ask_pm`). Then each step takes the place of
 * the user's message along: `passedOn` finds it when the orchestrator writes to the PM, the message
 * and then the PM's turn carry it (`UserInput.askedFor`, `LoopGuard`). `record` keeps it with the
 * issue once that exists.
 *
 * It is known only when every step is certain. A turn that got a second message while it ran (one
 * steered into it) may answer either, and a turn nobody's message started answers none: both
 * record nothing. So does everything the PM files in a turn of its own, such as after a later
 * answer to its question. Nothing here lets anyone do more: the factory takes the issue on by its
 * author, as any other (§10.1).
 */
export class UserRequests {
  constructor(private readonly deps: UserRequestsDeps) {}

  /** The user's own message in this chat that the turn making this call answers. */
  passedOn(caller: MessageOrigin): UserRequestRef | null {
    if (caller.caller !== "mcp" || !caller.sessionId || !this.deps.loops.humanLed(caller)) {
      return null;
    }
    const message = this.onlyMessage(caller.sessionId);
    // `from` names every sender but the user.
    if (!message || message.item.input.from) return null;
    return { sessionId: caller.sessionId, itemId: message.item.id, at: message.at };
  }

  /** The user's message the PM's turn making this call works on: to it, or to the orchestrator. */
  behind(caller: MessageOrigin): UserRequestRef | null {
    if (caller.caller !== "mcp" || !caller.sessionId) return null;
    const askedFor = this.deps.loops.askedFor(caller.sessionId);
    if (!askedFor) return this.passedOn(caller);
    return this.onlyMessage(caller.sessionId) ? askedFor : null;
  }

  /**
   * Keep what an issue was filed for. The issue exists by now, so a failure is only logged: an
   * error would make the PM file it again.
   */
  record(projectId: string, issueNumber: number, askedFor: UserRequestRef): void {
    try {
      const request = { projectId, issueNumber, askedFor };
      this.deps.store.append([
        { type: "factory.request.recorded", sessionId: null, payload: { request } },
      ]);
    } catch (error) {
      this.deps.log?.(`orchestration: the request behind #${issueNumber}: ${errorMessage(error)}`);
    }
  }

  /** The message of the session's running turn, unless it had more than one (or none). */
  private onlyMessage(sessionId: string): { item: ItemOf<"user_message">; at: string } | null {
    const threadId = this.deps.repo.find(sessionId)?.session.rootThreadId;
    if (!threadId) return null;
    // A tool call comes from a turn that runs. None running here means its start hasn't arrived
    // yet, and the turn before it answered something else.
    const running = this.deps.db
      .select({ id: turns.id })
      .from(turns)
      .where(
        and(
          eq(turns.sessionId, sessionId),
          eq(turns.threadId, threadId),
          eq(turns.status, "running"),
        ),
      )
      .limit(2)
      .all();
    const [turn] = running;
    if (!turn || running.length > 1) return null;
    const messages = this.deps.db
      .select({ data: items.data, at: items.createdAt })
      .from(items)
      .where(
        and(
          eq(items.sessionId, sessionId),
          eq(items.threadId, threadId),
          eq(items.turnId, turn.id),
          eq(items.kind, "user_message"),
        ),
      )
      .limit(2)
      .all();
    const [message] = messages;
    if (messages.length !== 1 || message?.data.kind !== "user_message") return null;
    return { item: message.data, at: message.at };
  }
}
