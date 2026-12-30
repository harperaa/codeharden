import {
  type ApprovalDecision,
  type DashboardQuestionFacts,
  type DashboardRecommendation,
  type Item,
  type ItemOf,
  redactSecrets,
  type Session,
} from "@codeden/contracts";
import type { Draft } from "./draft";

/**
 * The question or approval request an inbox item mirrors (`docs/codeharden-dashboard.md`,
 * "Actions and their guards"): what the confirm shows, the recommendation a question carries,
 * and which decisions an approval may be given from here.
 */

export interface QuestionInfo {
  question: DashboardQuestionFacts | null;
  recommendation: DashboardRecommendation | null;
  /**
   * For an approval request: which decisions the Dashboard may send. Both false sends the person
   * to the inbox, which shows the full card.
   */
  approval: { approve: boolean; deny: boolean } | null;
}

const NONE: QuestionInfo = { question: null, recommendation: null, approval: null };

/**
 * A question asking the owner to merge an upstream sync: answered in the inbox, never by a
 * shortcut. Wide on purpose: any question that names a sync or upstream and a way of taking it in
 * (merge, land, bring in, pull in, take, accept, approve), with or without a pull request number.
 * A false match only loses the one-click answer.
 */
export function isSyncDecisionQuestion(text: string): boolean {
  return (
    /\b(sync(s|ed|ing)?|upstream)\b/i.test(text) &&
    /\b(merg(e|es|ed|ing)|land(s|ed|ing)?|bring(s|ing)? in|pull(s|ing)? in|tak(e|es|ing)|accept(s|ed|ing)?|approv(e|es|ed|ing))\b/i.test(
      text,
    )
  );
}

/** Whether a question names pull request `number` ("#12", "PR 12", "pull request 12"). */
export function namesPullRequest(text: string, number: number): boolean {
  return new RegExp(`(?:#|\\b(?:pr|pull request)\\s*#?)${number}\\b`, "i").test(text);
}

const DECISION_LABELS: Record<ApprovalDecision, string> = {
  allow_once: "Allow once",
  allow_session: "Allow for the session",
  deny: "Deny",
};

const clip = (text: string, max: number) => (text.length > max ? `${text.slice(0, max)}…` : text);

/** A tool input in a line, as the inbox card summarises it: compact JSON, cut. */
function inputSummary(input: unknown): string {
  if (input === undefined || input === null) return "";
  try {
    return clip(typeof input === "string" ? input : JSON.stringify(input), 600);
  } catch {
    return "";
  }
}

/**
 * Everything the inbox card shows of an approval request, redacted: what it is, why it was
 * flagged, the command, the working folder, the paths, the tool and its input, and a link.
 */
export function approvalText(item: ItemOf<"approval_request">): string {
  const paths = item.paths ?? [];
  const lines = [
    item.title,
    item.reason ? `Why it was flagged: ${item.reason}` : null,
    item.command ? `Command: ${item.command}` : null,
    item.cwd ? `Working folder: ${item.cwd}` : null,
    paths.length
      ? `Paths: ${paths.slice(0, 10).join(", ")}${paths.length > 10 ? ` and ${paths.length - 10} more` : ""}`
      : null,
    item.toolName
      ? `Tool: ${item.toolName}${item.toolInput !== undefined ? `; input: ${inputSummary(item.toolInput)}` : ""}`
      : null,
    item.url ? `Link it asks you to open: ${item.url}` : null,
  ].filter((l): l is string => !!l);
  return redactSecrets(lines.join("\n")).slice(0, 4000);
}

/**
 * Which decisions the Dashboard may send: only for a plain command approval (no link to open)
 * and only a decision the request's own options offer. Anything else is decided in the inbox.
 */
export function approvalDecisions(item: ItemOf<"approval_request">): {
  approve: boolean;
  deny: boolean;
} {
  const plain = item.action === "command" && !item.url;
  return {
    approve: plain && item.options.includes("allow_once"),
    deny: plain && item.options.includes("deny"),
  };
}

export function questionOf(draft: Draft, item: Item | null, asker: Session | null): QuestionInfo {
  const role = asker?.role ?? "agent";
  if (item?.kind === "approval_request") {
    return {
      question: {
        questionId: item.requestId,
        text: approvalText(item),
        options: item.options.map((o) => DECISION_LABELS[o]),
        needsInbox: false,
        fromRole: role,
      },
      recommendation: null,
      approval: approvalDecisions(item),
    };
  }
  if (item?.kind !== "user_question") return NONE;
  const first = item.questions[0];
  if (!first) return NONE;
  const options = first.options.map((o) => redactSecrets(o.label).slice(0, 300));
  const text = redactSecrets(first.question).slice(0, 4000);
  // Changed lines (`hardenDiff`) are shown in full only on the card in the inbox and the chat.
  const needsInbox =
    item.questions.length > 1 || first.multiSelect || options.length === 0 || !!first.hardenDiff;
  const question = {
    questionId: first.id,
    text,
    options: options.slice(0, 20),
    needsInbox,
    fromRole: role,
  };
  const none = { question, recommendation: null, approval: null };
  if (needsInbox || isSyncDecisionQuestion(text) || draft.kind !== "question") return none;
  // The answer sent is the agent's own option. It is offered only when what is shown is exactly
  // that option: one that redaction or the length limit would change is answered in the inbox.
  const raw = first.options.map((o) => o.label);
  const exact = (label: string | undefined) =>
    label !== undefined && redactSecrets(label).slice(0, 300) === label ? label : null;
  const marked = raw.find((o) => /\(recommended\)/i.test(o));
  if (marked !== undefined) {
    const labelled = exact(marked);
    return {
      ...none,
      recommendation: labelled ? { questionId: first.id, option: labelled, why: "labelled" } : null,
    };
  }
  const first0 = exact(raw[0]);
  if ((role === "pm" || role === "orchestrator") && first0) {
    return {
      ...none,
      recommendation: { questionId: first.id, option: first0, why: "first_option_from_manager" },
    };
  }
  return none;
}
