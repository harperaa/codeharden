import type { ItemOf, UserQuestion } from "@codeden/contracts";
import { conflict } from "../errors";
import type { AskOutcome, QuestionBroker } from "../sessions/questions";

/**
 * The person's own yes, for the setup steps that can't rest on an agent's word (§10.1): creating a
 * GitHub repository (`setup-repository.ts`), switching on what works, merges or spends by itself
 * (`setup-mode.ts`) and a vision that protects less (`setup-vision.ts`). An agent reads text anyone
 * can write, so CodeDen asks the person itself, in the chat and the inbox, saying exactly what
 * would happen, and only their own answer to exactly that lets it happen, once. A yes covers the
 * try it was given for: one that fails, whatever for, has used it up.
 */

/** Something a person is asked about. */
export interface Proposal {
  projectId: string;
  /** Everything they agree to: another value in any of it is another question. */
  key: string;
  /** The answer that agrees. It names what happens, so the answer on record says it too. */
  yes: string;
  question: Omit<UserQuestion, "id">;
}

/** The turn whose chat shows the question. */
export interface AskingTurn {
  sessionId: string;
  threadId: string;
  turnId: string;
}

/** What came of asking when it wasn't a yes: nothing was done. */
export type NotDone = { status: "declined"; answer: string | null } | { status: "pending" };

export interface AgreementDeps {
  questions: Pick<QuestionBroker, "ask">;
  /** A question's item as it is now, to read an answer that came after the tool returned. */
  question: (sessionId: string, requestId: string) => ItemOf<"user_question"> | undefined;
}

/** What a person was asked about, kept until it is done or they said no. */
interface Asked {
  projectId: string;
  /** The question still open, or answered since; null once its answer was yes. */
  waiting: { sessionId: string; requestId: string } | null;
}

export class Agreements {
  /** In memory: after a restart the person is asked again, which is the safe side. */
  private readonly asked = new Map<string, Asked>();
  /** Projects with a question on screen or its answer being carried out. */
  private readonly busy = new Set<string>();

  constructor(private readonly deps: AgreementDeps) {}

  /**
   * Ask the person about this exact proposal, or read the answer they gave since the last call,
   * and on their yes do it at once: nothing that can fail comes between the two.
   */
  async decide<T>(
    p: Proposal,
    turn: AskingTurn,
    signal: AbortSignal | undefined,
    run: () => Promise<T>,
  ): Promise<{ status: "done"; value: T } | NotDone> {
    const answer = await this.ask(p, turn, signal);
    if (answer.status !== "agreed") return answer;
    return { status: "done", value: await this.carryOut(p, run) };
  }

  /**
   * Do what the person said yes to on a page of CodeDen's that showed them this exact proposal,
   * rather than to a question in a chat. Like that answer it covers this proposal alone, once.
   */
  decidedInPerson<T>(p: Pick<Proposal, "key" | "projectId">, run: () => Promise<T>): Promise<T> {
    this.keep(p);
    return this.carryOut(p, run);
  }

  /**
   * Keep a yes for one more try. Only for a step that was half done when it failed, where the rest
   * is what they agreed to and nothing else: a push to the repository they said yes to.
   */
  keep({ key, projectId }: Pick<Proposal, "key" | "projectId">): void {
    this.asked.set(key, { projectId, waiting: null });
  }

  /** What has to work before anyone is asked. When it fails, answers given for it are used up. */
  async before<T>(projectId: string, run: () => Promise<T> | T): Promise<T> {
    try {
      return await run();
    } catch (error) {
      for (const [key, { projectId: of, waiting }] of this.asked) {
        const open = waiting && this.deps.question(waiting.sessionId, waiting.requestId)?.status;
        if (of === projectId && open !== "in_progress") this.asked.delete(key);
      }
      throw error;
    }
  }

  private async ask(
    p: Proposal,
    turn: AskingTurn,
    signal?: AbortSignal,
  ): Promise<{ status: "agreed" } | NotDone> {
    const { key, projectId } = p;
    const before = this.asked.get(key);
    if (before && !before.waiting) return { status: "agreed" };
    if (before?.waiting) {
      const item = this.deps.question(before.waiting.sessionId, before.waiting.requestId);
      if (item?.status === "in_progress") return { status: "pending" };
      this.asked.delete(key);
      if (item?.status === "completed" && item.decidedBy === "user") {
        return this.settle(p, item.answers ?? {});
      }
      // Dismissed, or the question is gone: ask again below.
    }
    if (this.busy.has(projectId)) return { status: "pending" };
    this.busy.add(projectId);
    let outcome: AskOutcome;
    try {
      const { sessionId, threadId, turnId } = turn;
      outcome = await this.deps.questions.ask(sessionId, { threadId, turnId }, p.question, signal);
    } finally {
      this.busy.delete(projectId);
    }
    if (outcome.status === "pending") {
      const waiting = { sessionId: turn.sessionId, requestId: outcome.requestId };
      this.asked.set(key, { projectId, waiting });
      return { status: "pending" };
    }
    if (outcome.status === "dismissed") return { status: "declined", answer: null };
    // Another agent's answer (a project manager's) is never the person's.
    if (outcome.by !== "user") return { status: "declined", answer: null };
    return this.settle(p, outcome.answers);
  }

  /** Yes is the agreeing option alone: with anything typed beside it, the person wants a change. */
  private settle(p: Proposal, answers: Record<string, string[]>): { status: "agreed" } | NotDone {
    const given = Object.values(answers).flat();
    if (given.length === 1 && given[0] === p.yes) {
      this.keep(p);
      return { status: "agreed" };
    }
    return { status: "declined", answer: given.join(", ").trim() || null };
  }

  private async carryOut<T>(
    { key, projectId }: Pick<Proposal, "key" | "projectId">,
    run: () => Promise<T>,
  ): Promise<T> {
    // Used up from here on, whatever comes of it.
    this.asked.delete(key);
    if (this.busy.has(projectId)) throw conflict("This is being done already", "in_progress");
    this.busy.add(projectId);
    try {
      return await run();
    } finally {
      this.busy.delete(projectId);
    }
  }
}
