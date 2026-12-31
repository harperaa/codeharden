import {
  type ItemOf,
  type OwnerGrantCover,
  type RuntimeResponse,
  unseenMarked,
} from "@codeden/contracts";
import { and, eq } from "drizzle-orm";
import { z } from "zod";
import { items } from "../../db/schema";
import { defineTool, type ServerToolContext, ToolError } from "../../mcp/define";
import { asTool } from "../../mcp/tools/factory/shared";
import type { AppServices } from "../../services/container";
import { cardCovers, cardIsTheOwners, questionCovers, questionIsTheOwners } from "./card-rules";
import { isDoc } from "./docs";
import { informChange } from "./inform";
import { recordOwnerRelease } from "./releases";
import { managedSession } from "./targets";
import { claimFields } from "./tools-changes";

/**
 * `answer_approval`: a manager answers an approval card or a question of one of its project's
 * agent sessions for the owner. Never a manager's own card, never one about a credential or a
 * sign-in, and only once at a time ("allow once"). Recorded as the PM's, not as the user's.
 */

type Request = ItemOf<"approval_request"> | ItemOf<"user_question">;

function openRequest(services: AppServices, sessionId: string, requestId: string): Request {
  const found = services.db
    .select({ data: items.data })
    .from(items)
    .where(and(eq(items.sessionId, sessionId), eq(items.status, "in_progress")))
    .all()
    .map((r) => r.data)
    .find(
      (d): d is Request =>
        (d.kind === "approval_request" || d.kind === "user_question") && d.requestId === requestId,
    );
  if (!found) throw new ToolError("That request isn't open any more.");
  return found;
}

interface Input {
  inboxItemId: string;
  decision?: "allow_once" | "deny" | undefined;
  answer?: string | undefined;
  answers?: Record<string, string> | undefined;
  note?: string | undefined;
  instruction?: string | undefined;
  grantId?: string | undefined;
}

/**
 * The whole card, as it was answered: nothing in it is shortened, since the owner sees what was
 * allowed only here. One too long to show is refused before (`cardIsTheOwners`).
 */
function cardLines(card: ItemOf<"approval_request">): string[] {
  const { toolInput: input } = card;
  // A command's own tool input repeats it.
  const repeats = isDoc(input) && Object.keys(input).length === 1 && input.command === card.command;
  return [
    card.title,
    ...(card.command ? [`Command: ${card.command}`] : []),
    ...(card.cwd ? [`In: ${card.cwd}`] : []),
    ...(card.toolName ? [`Tool: ${card.toolName}`] : []),
    ...(input === undefined || repeats ? [] : [`Input: ${JSON.stringify(input, null, 2)}`]),
    ...(card.paths?.length ? [`Files: ${card.paths.join(", ")}`] : []),
    ...(card.reason ? [`Why it asked: ${card.reason}`] : []),
  ].map(unseenMarked);
}

/** What is sent to the agent, what it needs, and how the owner reads it. */
function answerTo(
  request: Request,
  input: Input,
): { response: RuntimeResponse; covers: OwnerGrantCover[]; what: string; lines: string[] } {
  if (request.kind === "approval_request") {
    if (!input.decision) throw new ToolError("This is an approval card: pass `decision`.");
    if (input.decision === "allow_once") {
      const why = cardIsTheOwners(request);
      if (why) throw new ToolError(`This card stays with the owner. ${why} Nothing was answered.`);
      if (!request.options.includes("allow_once")) {
        throw new ToolError("This card can't be allowed once. Nothing was answered.");
      }
    }
    return {
      response: {
        kind: "approval",
        decision: input.decision,
        decidedBy: "pm",
        ...(input.note ? { message: input.note } : {}),
      },
      covers: input.decision === "allow_once" ? cardCovers(request) : ["approvals"],
      what: `${input.decision === "allow_once" ? "Allowed once" : "Denied"}: ${request.title}`,
      lines: cardLines(request),
    };
  }
  const why = questionIsTheOwners(request);
  if (why) throw new ToolError(`This question stays with the owner. ${why} Nothing was answered.`);
  const answers = Object.fromEntries(
    request.questions.map((q) => {
      const answer = input.answers?.[q.id] ?? input.answer;
      if (!answer) {
        throw new ToolError(
          `Pass \`answer\`, or \`answers\` with one for each of: ${request.questions.map((x) => `${x.id} (${x.question})`).join("; ")}`,
        );
      }
      return [q.id, [answer]];
    }),
  );
  return {
    response: { kind: "answer", answers },
    covers: questionCovers(request),
    what: "Answered an agent's question",
    lines: request.questions.map((q) => `${q.question} → ${answers[q.id]?.[0]}`),
  };
}

async function answer(input: Input, ctx: ServerToolContext) {
  const { services } = ctx;
  const { ownerGrants } = services.orchestration;
  const manager = ownerGrants.manager(ctx);
  const item = services.inbox.find(input.inboxItemId);
  if (!item?.sessionId || !item.requestId || !["approval", "question"].includes(item.kind)) {
    throw new ToolError(`${input.inboxItemId} is no approval card or question in the inbox.`);
  }
  if (item.status !== "open") throw new ToolError(`That was already ${item.status}.`);
  const session = managedSession(services, manager, { id: item.sessionId });
  // The card as the session has it, not the inbox's copy.
  const request = openRequest(services, session.id, item.requestId);
  const reply = answerTo(request, input);
  const authority = ownerGrants.authorize(
    ctx,
    { projectId: session.projectId, covers: reply.covers },
    input,
  );
  await services.sessions.respond(
    session.id,
    { requestId: item.requestId, response: reply.response },
    "pm",
  );
  if (reply.covers.includes("release") && session.projectId) {
    const { projectId, id } = session;
    recordOwnerRelease(services, authority, { projectId, tag: null, releaseSessionId: id });
  }
  informChange(services.inbox, authority, {
    what: reply.what,
    lines: [`Session: ${session.title ?? session.purpose}`, ...reply.lines],
    projectId: session.projectId,
  });
  return `${reply.what}. The agent goes on.`;
}

export const answerApproval = defineTool({
  name: "answer_approval",
  description:
    "Answer an approval card (`decision`) or a question (`answer`) of one of your project's agent sessions for the owner, so the work goes on. Only in a turn the owner's own message started, with their words in `instruction`, or under a live grant that covers approvals; a card that releases, deploys or merges needs that cover too. Read the command first and allow it only when the owner's request needs it. Cards about credentials and sign-ins, MCP servers' forms and your own cards stay with the owner.",
  roles: ["orchestrator", "pm"],
  scope: "global",
  input: z.object({
    inboxItemId: z.string().min(1).describe("The card's or question's inbox item"),
    decision: z.enum(["allow_once", "deny"]).optional().describe("For an approval card"),
    answer: z.string().min(1).max(10_000).optional().describe("For a question"),
    answers: z
      .record(z.string(), z.string().min(1).max(10_000))
      .optional()
      .describe("For several questions: one answer by question id"),
    note: z.string().max(2000).optional().describe("Told to the agent, e.g. why it was denied"),
    ...claimFields,
  }),
  handler: (input, ctx) => asTool(() => answer(input, ctx)),
});
