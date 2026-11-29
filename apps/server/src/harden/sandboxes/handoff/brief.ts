import { HARDEN_HANDOFF_TEXT, redactAndCount, type Session } from "@codeden/contracts";
import { buildHandoffBrief, handoffTranscript } from "../../../services/sessions/handoff-brief";
import type { SessionRepo } from "../../../services/sessions/repo";
import type { UtilityService } from "../../../services/utility";

/** Root-thread items the utility model's transcript is made from (the newest of them). */
const TRANSCRIPT_ITEMS = 600;

export interface HandoffBriefInput {
  repo: SessionRepo;
  /** Writes the summary when the project has a utility model; null without one. */
  utility?: Pick<UtilityService, "handoffSummary">;
  source: Session;
  providerName: string;
  from: string;
  to: string;
  /** The branch pushed for the new session to start from. */
  branch: string;
  wipCommitted: boolean;
  /** Every value the server knows is secret (stored keys, the GitHub token): taken out by value. */
  known: string[];
}

/**
 * The first message of the session that continues another one on a new place (phase C10): upstream's
 * handoff brief (the task, later requests, where it got to, the open todo list, the files it
 * edited), written from the old session's own records and, when the project has a utility model,
 * its summary; with a head that says where it came from, that it isn't a move (the provider's
 * conversation didn't follow), and whether uncommitted work went into a `wip:` commit. The whole
 * brief is redacted: known secrets by value, anything token-shaped by the shared rules.
 */
export async function hardenHandoffBrief(input: HandoffBriefInput): Promise<string> {
  const { repo, source } = input;
  const requests = repo
    .rootItems(source, ["user_message"])
    .flatMap((i) => (i.kind === "user_message" ? [i] : []));
  const transcript = handoffTranscript(
    repo.rootItems(source, ["user_message", "assistant_message", "tool_call"], TRANSCRIPT_ITEMS),
    source.worktreePath ?? source.cwd,
    requests[0],
  );
  const summary = (await input.utility?.handoffSummary(transcript).catch(() => null)) ?? null;
  const replies = repo.rootItems(source, ["assistant_message"], 5).reverse();
  const lastReply =
    replies.flatMap((i) => (i.kind === "assistant_message" && i.text.trim() ? [i.text] : []))[0] ??
    null;
  const [todo] = repo.rootItems(source, ["todo_list"], 1);
  const lastTurnId = repo.rootTurnIds(source).at(-1);
  const body = buildHandoffBrief({
    // Its folder was on another machine (or this one): nothing here is in it.
    session: { ...source, worktreePath: null },
    providerName: input.providerName,
    restored: false,
    requests,
    lastReply,
    todos: todo?.kind === "todo_list" ? todo : null,
    lastTurn: lastTurnId ? repo.turn(source.id, lastTurnId) : null,
    edits: repo.fileEdits(source.id),
    summary,
  });
  const head = [
    `## Continued from ${input.from} on ${input.to}`,
    "",
    `This session continues the work of another session, which ran on ${input.from}; it now runs on ${input.to}. ${HARDEN_HANDOFF_TEXT.notAMove}`,
    `Its branch \`${input.branch}\` was pushed before the handover, and your branch starts from it.`,
    input.wipCommitted
      ? "Its uncommitted changes went into a `wip:` commit on that branch: look at it before you build on it."
      : "",
  ]
    .filter(Boolean)
    .join("\n");
  return redactAndCount(`${head}\n\n${body}`, { known: input.known }).text;
}
