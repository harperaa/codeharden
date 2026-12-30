import type { MessageSender, Session, UserInput } from "@codeden/contracts";
import { and, eq } from "drizzle-orm";
import type { Db } from "../../db/client";
import { items } from "../../db/schema";
import type { TurnDelivery } from "../../services/orchestration/loop-guard";
import { formatAnswers } from "../../services/sessions/questions";

/** What started a manager's latest turn. */
export interface ManagerTurn {
  /** Who the message was from, as the server delivered it (never read from its text). */
  from: MessageSender;
  /** Set only when the owner sent the message themselves. */
  owner: { text: string; thisComputer: boolean } | null;
  /** When it was delivered (epoch ms). */
  at: number;
}

const LATE_ANSWER = "Answer to your earlier question:\n";

/**
 * The messages that start the orchestrator's and the PMs' turns, as they were before CodeDen put
 * the status digest and the updates in front (which quote issues, pull requests and other
 * agents), and taken from the delivery itself, never from what a runner or a provider reports
 * back. Kept in memory: after a restart nobody's turn is known to be the owner's until their next
 * message, and grants already recorded go on.
 */
export class OwnerTurns {
  private readonly turns = new Map<string, ManagerTurn>();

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
    return {
      accepted: () => {
        delivery.accepted();
        this.turns.set(session.id, {
          from,
          owner: this.ownerOf(session.id, from, input),
          at: this.now(),
        });
      },
      failed: (mayHaveStarted) => {
        delivery.failed(mayHaveStarted);
        if (!mayHaveStarted && before) this.turns.set(session.id, before);
      },
    };
  }

  of(sessionId: string): ManagerTurn | null {
    return this.turns.get(sessionId) ?? null;
  }

  /**
   * Everything the owner said in the running turn: the message that started it, and their answers
   * to questions the manager asked them during it.
   */
  said(sessionId: string): { text: string; thisComputer: boolean }[] {
    const turn = this.of(sessionId);
    if (!turn?.owner) return [];
    const answers = this.answered(sessionId)
      .filter((a) => a.at >= turn.at)
      .map((a) => ({ text: a.words, thisComputer: false }));
    return [turn.owner, ...answers];
  }

  private ownerOf(sessionId: string, from: MessageSender, input: UserInput): ManagerTurn["owner"] {
    if (from !== "user" || input.from !== undefined) return null;
    if (input.fromThisComputer !== undefined) {
      return { text: input.text, thisComputer: input.fromThisComputer };
    }
    // The owner's late answer to a question: the server writes the message, with the manager's
    // own question in it, so only the answer counts, as the question's record has it.
    if (!input.text.startsWith(LATE_ANSWER)) return null;
    const rest = input.text.slice(LATE_ANSWER.length);
    const found = this.answered(sessionId).find((a) => a.formatted === rest);
    return found ? { text: found.words, thisComputer: false } : null;
  }

  /** The questions of `ask_user` the owner answered in a session. */
  private answered(sessionId: string): { words: string; formatted: string; at: number }[] {
    return this.db
      .select({ data: items.data, at: items.createdAt })
      .from(items)
      .where(and(eq(items.sessionId, sessionId), eq(items.kind, "user_question")))
      .all()
      .flatMap(({ data, at }) => {
        if (data.kind !== "user_question" || !data.deferred || data.decidedBy !== "user") return [];
        const answers = data.answers ?? {};
        const words = data.questions.flatMap((q) => answers[q.id] ?? []).join("\n");
        return words
          ? [{ words, formatted: formatAnswers(data, answers), at: Date.parse(at) }]
          : [];
      });
  }
}
