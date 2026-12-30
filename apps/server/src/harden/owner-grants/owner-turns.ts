import type {
  MessageSender,
  OwnerGrantCover,
  Session,
  Timestamp,
  UserInput,
} from "@codeden/contracts";
import { and, desc, eq, lte } from "drizzle-orm";
import type { Db } from "../../db/client";
import { items, sessions, turns } from "../../db/schema";
import { turnsNewestFirst } from "../../db/turn-order";
import type { TurnDelivery } from "../../services/orchestration/loop-guard";
import { formatAnswers } from "../../services/sessions/questions";
import type { OwnerText } from "./owner-words";
import { readOwner } from "./word-covers";

/** What the owner said, and from where. */
export interface OwnerSaid extends OwnerText {
  thisComputer: boolean;
}

/** What started a manager's latest turn. */
export interface ManagerTurn {
  /** Who the message was from, as the server delivered it (never read from its text). */
  from: MessageSender;
  /** Set only when the owner sent the message themselves, until they end a grant. */
  owner: OwnerSaid[] | null;
  /** When it was delivered (epoch ms). */
  at: number;
  /** The turn the message started or joined; null until that turn is seen. */
  turnId: string | null;
  /** The session's newest turn before it; the next one is the message's. */
  after: string | null;
  /** The owner ended a grant of this session's since. */
  ended: boolean;
}

/**
 * - live: the turn the owner's message started is running.
 * - over: it has ended, and the running one began without a message (an agent's own CLI can start
 *   one, e.g. when a background command ends).
 * - ended: the owner ended a grant during it.
 * - none: something else started the turn.
 */
export type OwnerTurnState = "live" | "over" | "ended" | "none";

const LATE_ANSWER = "Answer to your earlier question:\n";
/** How many of a session's newest turns are looked through for a message's own. */
const RECENT_TURNS = 50;

/**
 * The messages that start the orchestrator's and the PMs' turns, as they were before CodeDen put
 * the status digest and the updates in front (which quote issues, pull requests and other
 * agents), and taken from the delivery itself, never from what a runner or a provider reports
 * back. The owner's words count only while the turn they started runs. Kept in memory: after a
 * restart nobody's turn is known to be the owner's until their next message, and grants already
 * recorded go on.
 */
export class OwnerTurns {
  private readonly turns = new Map<string, ManagerTurn>();
  /** A message on its way, and the turn it would replace: ending a grant reaches both. */
  private readonly onTheWay = new Map<string, ManagerTurn[]>();

  constructor(
    private readonly db: Db,
    private readonly now: () => number = Date.now,
  ) {}

  /**
   * A message is on its way to a role session (`LoopGuard.beginTurn`, whose answer is `delivery`).
   * Until the runner took it the session has no turn to rest on. A definite refusal puts back the
   * turn that is running; an unknown outcome leaves none.
   */
  begin(
    session: Session,
    from: MessageSender,
    input: UserInput,
    delivery: TurnDelivery,
  ): TurnDelivery {
    if (session.role === "agent") return delivery;
    const before = this.turns.get(session.id);
    this.turns.delete(session.id);
    const recent = this.recentTurns(session.id);
    const running = recent.filter((t) => t.status === "running");
    const turn: ManagerTurn = {
      from,
      owner: this.ownerOf(session.id, from, input),
      at: this.now(),
      // A message that meets a running turn joins it.
      turnId: running.length === 1 ? (running[0]?.id ?? null) : null,
      after: recent[0]?.id ?? null,
      ended: false,
    };
    const both = before ? [turn, before] : [turn];
    this.onTheWay.set(session.id, both);
    const settled = () => {
      if (this.onTheWay.get(session.id) === both) this.onTheWay.delete(session.id);
    };
    return {
      accepted: () => {
        delivery.accepted();
        settled();
        this.turns.set(session.id, turn);
      },
      failed: (mayHaveStarted) => {
        delivery.failed(mayHaveStarted);
        settled();
        if (!mayHaveStarted && before) this.turns.set(session.id, before);
      },
    };
  }

  of(sessionId: string): ManagerTurn | null {
    return this.turns.get(sessionId) ?? null;
  }

  /** The owner ended a grant of this session's: nothing they said so far counts any more. */
  forget(sessionId: string): void {
    const current = this.turns.get(sessionId);
    for (const turn of [...(current ? [current] : []), ...(this.onTheWay.get(sessionId) ?? [])]) {
      if (turn.owner) turn.ended = true;
      turn.owner = null;
    }
  }

  /**
   * Everything the owner said in the running turn, the message that started it and their answers
   * to questions the manager asked them during it, and what they said not to do, less what they
   * asked for later. Nothing once that turn has ended.
   */
  said(sessionId: string): {
    state: OwnerTurnState;
    said: OwnerSaid[];
    refused: OwnerGrantCover[];
    leftOut: number[];
  } {
    const nothing = (state: OwnerTurnState) => ({ state, said: [], refused: [], leftOut: [] });
    const turn = this.of(sessionId);
    if (turn?.ended) return nothing("ended");
    if (!turn?.owner) return nothing("none");
    if (!this.isRunning(sessionId, turn)) return nothing("over");
    const answers = this.answered(sessionId).filter((a) => a.at >= turn.at);
    const said = [...turn.owner, ...answers.flatMap((a) => a.said)];
    const refused = new Set<OwnerGrantCover>();
    const leftOut = new Set<number>();
    for (const { text, asked } of said) {
      const read = readOwner(text, asked);
      for (const { covers, read: words } of read.sentences) {
        for (const cover of covers) refused.delete(cover);
        if (!covers.includes("merge")) continue;
        const named = `${words} ${read.yesTo ?? ""}`.matchAll(/#(\d+)\b/g);
        for (const [, number] of named) leftOut.delete(Number(number));
      }
      for (const cover of read.refused) refused.add(cover);
      for (const number of read.leftOut) leftOut.add(number);
    }
    return { state: "live", said, refused: [...refused], leftOut: [...leftOut] };
  }

  /** Whether the one turn that runs is the one the message started. */
  private isRunning(sessionId: string, turn: ManagerTurn): boolean {
    const recent = this.recentTurns(sessionId);
    if (turn.turnId === null) {
      const at = recent.findIndex((t) => t.id === turn.after);
      const since = at === -1 ? (turn.after === null ? recent : []) : recent.slice(0, at);
      turn.turnId = since.at(-1)?.id ?? null;
    }
    const running = recent.filter((t) => t.status === "running");
    return running.length === 1 && running[0]?.id === turn.turnId;
  }

  private rootThread(sessionId: string): string | null {
    const row = this.db
      .select({ threadId: sessions.rootThreadId })
      .from(sessions)
      .where(eq(sessions.id, sessionId))
      .get();
    return row?.threadId ?? null;
  }

  /** The session's own turns (not its subagents'), newest first. */
  private recentTurns(sessionId: string): { id: string; status: string }[] {
    const threadId = this.rootThread(sessionId);
    if (!threadId) return [];
    return this.db
      .select({ id: turns.id, status: turns.status })
      .from(turns)
      .where(and(eq(turns.sessionId, sessionId), eq(turns.threadId, threadId)))
      .orderBy(...turnsNewestFirst)
      .limit(RECENT_TURNS)
      .all();
  }

  private ownerOf(sessionId: string, from: MessageSender, input: UserInput): ManagerTurn["owner"] {
    if (from !== "user" || input.from !== undefined) return null;
    if (input.fromThisComputer !== undefined) {
      const asked = input.sentAt ? this.lastMessage(sessionId, input.sentAt) : null;
      return [{ text: input.text, asked, thisComputer: input.fromThisComputer }];
    }
    // The owner's late answer to a question: the server writes the message, with the manager's
    // own question in it, so only the answer counts, as the question's record has it.
    if (!input.text.startsWith(LATE_ANSWER)) return null;
    const rest = input.text.slice(LATE_ANSWER.length);
    return this.answered(sessionId).find((a) => a.formatted === rest)?.said ?? null;
  }

  /** The manager's last message the owner could read when they sent theirs. */
  private lastMessage(sessionId: string, sentAt: Timestamp): string | null {
    const threadId = this.rootThread(sessionId);
    if (!threadId) return null;
    const last = this.db
      .select({ data: items.data })
      .from(items)
      .where(
        and(
          eq(items.sessionId, sessionId),
          eq(items.threadId, threadId),
          eq(items.kind, "assistant_message"),
          eq(items.status, "completed"),
          lte(items.updatedAt, sentAt),
        ),
      )
      .orderBy(desc(items.updatedAt), desc(items.position))
      .limit(1)
      .get()?.data;
    return last?.kind === "assistant_message" ? last.text : null;
  }

  /** The questions of `ask_user` the owner answered in a session. */
  private answered(sessionId: string): { said: OwnerSaid[]; formatted: string; at: number }[] {
    return this.db
      .select({ data: items.data, at: items.createdAt })
      .from(items)
      .where(and(eq(items.sessionId, sessionId), eq(items.kind, "user_question")))
      .all()
      .flatMap(({ data, at }) => {
        if (data.kind !== "user_question" || !data.deferred || data.decidedBy !== "user") return [];
        const answers = data.answers ?? {};
        const said = data.questions.flatMap((q) => {
          const text = (answers[q.id] ?? []).join("\n");
          return text ? [{ text, asked: q.question, thisComputer: false }] : [];
        });
        if (said.length === 0) return [];
        return [{ said, formatted: formatAnswers(data, answers), at: Date.parse(at) }];
      });
  }
}
