import {
  type ApprovalDecision,
  answerFormatName,
  type DenItem,
  githubPrId,
  type Id,
  type InboxItem,
  type ItemOf,
  parseNumberAnswer,
  type RuntimeResponse,
  SPEC_FEEDBACK_MAX,
  UNSEEN,
  withoutBidi,
} from "@codeden/contracts";
import type { DenNeed, DenOption } from "../model/engine";
import { sameWords } from "../model/phrases";
import { plural, words } from "../model/words";
import { allowedBy, READABLE } from "./approvals";
import { plainText } from "./plain";
import { type OnlyOne, whichStop } from "./sayings";

/**
 * What waits on the person, with its real choices, and the call each of them makes: the same ones
 * as the cards of the full app (`thread/cards/`, `factory/spec-approval.tsx`, `use-retry-item.ts`).
 * Pure, so it is tested by itself: an answer must never go to the wrong thing.
 */
export type NeedCall =
  | { do: "respond"; sessionId: Id; requestId: Id; response: RuntimeResponse }
  | { do: "retry" | "dismiss"; projectId: Id; itemId: Id }
  | { do: "approve_spec"; projectId: Id; itemId: Id; version: string }
  | { do: "change_spec"; projectId: Id; itemId: Id; version: string; feedback: string }
  | { do: "merge"; prId: string; sha: string | undefined }
  | { do: "close_pull_request"; prId: string }
  | { do: "open"; page: DenPage };
/** A call that settles something. */
export type SettlingCall = Exclude<NeedCall, { do: "open" }>;

/**
 * What an option opens, always in the Den's own window (`window/`). First what the conversation has
 * no room for and is decided there: a request of an agent, a spec, a pull request. Then the pages
 * of CodeDen as they are.
 */
export type DenPage =
  | { kind: "request"; sessionId: Id; item: AgentRequest; plan: string | null }
  | { kind: "spec"; projectId: Id; itemId: Id; spec: OpenSpec }
  | { kind: "pull_request"; prId: string; canMerge: boolean }
  | { kind: "session"; sessionId: Id }
  | { kind: "item"; projectId: Id; itemId: Id };

export type AgentRequest = ItemOf<"approval_request"> | ItemOf<"user_question">;

export interface LiveNeed extends DenNeed {
  /** How it is asked in the conversation. */
  said: string;
  /** Whose question it is, for the window it is answered in; null when the orchestrator asks. */
  asker: string | null;
  /** The project it belongs to; null for the orchestrator's own. */
  projectId: string | null;
  /** Since when it waits, in epoch milliseconds: the oldest is asked first. */
  since: number;
  /** Its content is still being read: it isn't asked before that. */
  loading: boolean;
  /** An agent waits, and nothing says what for: often it was answered a moment ago. */
  unsure?: boolean;
  calls: Readonly<Record<string, NeedCall>>;
  /** What the person's own words do, or why they don't fit; null when only an option settles it. */
  write: ((text: string) => NeedCall | { problem: string }) | null;
}

/** The option that puts a question off while others wait behind it. */
export const LATER: DenOption = { id: "later", label: "Later" };

/** A question or an approval an agent waits on, from the inbox, with the item it mirrors. */
export interface OpenRequest {
  inbox: InboxItem;
  /** Null while it loads, and when it can't be read (`failed`). */
  item: AgentRequest | null;
  /** The plan that a plan approval is about. */
  plan: string | null;
  failed: boolean;
}

/** A feature's spec as it was read: a decision is made on exactly this version. */
export interface OpenSpec {
  version: string;
  summary: string;
  details: string | null;
  /** What it has to meet; approved together with the rest. */
  criteria: string[];
}

/** More choices than this don't fit a conversation. */
const MAX_OPTIONS = 5;

type Ask = Omit<LiveNeed, "id" | "since" | "workId" | "kind" | "asker" | "projectId">;

/** What to say about the work a request is for, or whose session asks. */
export interface Asker {
  /** "Save a cart (#164, Storefront)", or "The project manager of Storefront". */
  name: string;
  /** The orchestrator itself asks: its question stands alone. */
  itself: boolean;
}

const open = (label: string, page: DenPage): Pick<LiveNeed, "options" | "calls"> => ({
  options: [{ id: "open", label, primary: true, opens: true }],
  calls: { open: { do: "open", page } },
});

/** A question or an approval of a session, as something the person can settle here. */
export function requestNeed(
  request: OpenRequest,
  asker: Asker,
  kind: LiveNeed["kind"],
  workId: string | null,
): LiveNeed {
  const { inbox, item, plan } = request;
  const base = {
    id: `ask:${inbox.id}`,
    kind,
    workId,
    asker: asker.itself ? null : asker.name,
    projectId: asker.itself ? null : inbox.projectId,
    since: Date.parse(inbox.createdAt),
  };
  const sessionId = inbox.sessionId ?? "";
  const page: DenPage = { kind: "session", sessionId };
  if (item?.kind === "user_question") return { ...base, ...questionAsk(item, sessionId, asker) };
  // Also of a piece of work, whose need is otherwise an "answer": a world shows an approval exactly.
  if (item?.kind === "approval_request")
    return { ...base, kind: "approval", ...approvalAsk(item, sessionId, asker, plan) };
  const question = kind === "approval" ? titleOf(inbox.title) : plainText(inbox.title);
  return {
    ...base,
    question,
    detail: null,
    said: asker.itself ? question : `${asker.name} waits for you: ${question}`,
    freeText: false,
    write: null,
    loading: !request.failed,
    ...open("Open the conversation", page),
  };
}

function questionAsk(item: ItemOf<"user_question">, sessionId: Id, asker: Asker): Ask {
  const [first] = item.questions;
  const question = plainText(first?.question ?? "");
  // Several questions, several answers, or a form for an MCP server: those need the window.
  const simple =
    first !== undefined &&
    item.questions.length === 1 &&
    !first.multiSelect &&
    !item.mcpServer &&
    // CodeHarden: its changed lines are read on the card in the chat.
    !first.hardenDiff &&
    first.options.length <= MAX_OPTIONS &&
    first.options.every((o) => labelOf(o.label) !== "") &&
    (first.options.length > 0 || first.allowFreeText);
  if (!simple) {
    const all = item.questions.map((q) => plainText(q.question));
    const many = all.length > 1 ? `${words(all.length, true)} questions for you` : question;
    return {
      question: many,
      detail: all.length > 1 ? all.join("\n") : null,
      said: asker.itself ? many : `${asker.name} waits for you: ${many}`,
      freeText: false,
      write: null,
      loading: false,
      ...open(all.length > 1 ? "Answer them" : "Answer", {
        kind: "request",
        sessionId,
        item,
        plan: null,
      }),
    };
  }
  const answer = (text: string): NeedCall => ({
    do: "respond",
    sessionId,
    requestId: item.requestId,
    response: { kind: "answer", answers: { [first.id]: [text] } },
  });
  // None is the main one: which to pick is exactly what is asked.
  const options: DenOption[] = first.options.map((o, i) => ({
    id: `option-${i}`,
    label: labelOf(o.label),
    ...(o.description ? { hint: plainText(o.description) } : {}),
  }));
  const calls = Object.fromEntries(first.options.map((o, i) => [`option-${i}`, answer(o.label)]));
  const { format } = first;
  return {
    question,
    detail: null,
    said: asker.itself ? question : `${asker.name} has a question. ${question}`,
    options,
    calls,
    freeText: first.allowFreeText,
    write: first.allowFreeText
      ? (text) =>
          format && parseNumberAnswer(text, format) === undefined
            ? { problem: `That needs ${answerFormatName(format)}.` }
            : answer(text)
      : null,
    loading: false,
  };
}

export const DECISIONS: Record<ApprovalDecision, string> = {
  allow_once: "Approve once",
  deny: "Deny",
  allow_session: "Always allow this session",
};

/** As it is written, never tidied up: `read__all__keys` is a name, not emphasis. */
const titleOf = (title: string) => withoutBidi(title).replace(/\s*\n\s*/g, " ");

/** An option's words on its button; empty when nobody could see them. */
const labelOf = (label: string) => (label.replace(UNSEEN, "").trim() ? titleOf(label) : "");

/** What an approval can be answered with, the first of them the main one. */
export function decisionsOf(item: ItemOf<"approval_request">): ApprovalDecision[] {
  const order: ApprovalDecision[] = ["allow_once", "deny", "allow_session"];
  return order.filter((d) => item.options.includes(d));
}

/** An approval: everything it would allow is in `detail`, or it is decided in the window. */
function approvalAsk(
  item: ItemOf<"approval_request">,
  sessionId: Id,
  asker: Asker,
  plan: string | null,
): Ask {
  const isPlan = item.action === "plan";
  const title = isPlan ? "The plan is ready for you to read." : titleOf(item.title);
  const asks = isPlan ? "a plan ready for you" : `your approval: ${title}`;
  const said = asker.itself
    ? `I ${isPlan ? "have" : "need"} ${asks}`
    : `${asker.name} ${isPlan ? "has" : "asks for"} ${asks}`;
  const detail = allowedBy(item);
  const respond = (decision: ApprovalDecision, message?: string): NeedCall => ({
    do: "respond",
    sessionId,
    requestId: item.requestId,
    response: { kind: "approval", decision, ...(message ? { message } : {}) },
  });
  // Whoever one talks to waits for this, so other words are a no with a reason: a message of its
  // own would wait behind the very thing it is about.
  const inWords = asker.itself && item.options.includes("deny");
  const base = {
    question: title,
    said,
    freeText: inWords,
    ...(inWords ? { hint: "Or say what it should do instead" } : {}),
    write: inWords ? (text: string) => (agrees(text) ? CHOOSE : respond("deny", text)) : null,
    loading: false,
  };
  if (detail === null) {
    // A plan that isn't known here is only in its conversation, and nobody says yes to it unread.
    const page: DenPage =
      isPlan && !plan ? { kind: "session", sessionId } : { kind: "request", sessionId, item, plan };
    return {
      ...base,
      detail: null,
      ...open(isPlan ? "Read the plan" : "Read and decide", page),
    };
  }
  const offered = decisionsOf(item);
  return {
    ...base,
    detail,
    options: offered.map((d) => ({
      id: d,
      label: DECISIONS[d],
      ...(d === "allow_once" ? { primary: true } : {}),
    })),
    calls: Object.fromEntries(offered.map((decision) => [decision, respond(decision)])),
  };
}

/** What a piece of work asks of the person; null when it asks nothing. */
export function workNeed(
  item: DenItem,
  projectName: string,
  known: { request?: OpenRequest; spec?: OpenSpec; specFailed?: boolean },
): LiveNeed | null {
  if (!item.need) return null;
  const { kind, label } = item.need;
  const target = { projectId: item.projectId, itemId: item.id };
  const itemPage: DenPage = { kind: "item", ...target };
  const number = item.issue?.number ?? item.pr?.number;
  const name = `${titleOf(item.title)} (${number ? `#${number}, ` : ""}${projectName})`;
  if (kind === "answer" && known.request)
    return requestNeed(known.request, { name, itself: false }, kind, item.id);

  const stay = item.trail.at(-1);
  const base = {
    id: `${kind}:${item.id}:${item.finishedAt ?? item.pr?.number ?? item.attempts}`,
    kind,
    workId: item.id,
    asker: name,
    projectId: item.projectId,
    since: Date.parse(item.finishedAt ?? stay?.from ?? item.createdAt),
    detail: item.reason ? plainText(item.reason) : null,
    freeText: false,
    write: null,
    loading: false,
  };
  switch (kind) {
    case "merge":
      return {
        ...base,
        question: label,
        said: `${name} is ready for you to look at and merge.`,
        ...(item.pr
          ? open("Look and merge", {
              kind: "pull_request",
              prId: githubPrId(item.projectId, item.pr.number),
              canMerge: true,
            })
          : open("Open its page", itemPage)),
      };
    case "retry":
    case "retry_or_dismiss": {
      const rounds = item.attempts > 0 ? ` after ${plural(item.attempts, "round")} of review` : "";
      const pr = kind === "retry" ? item.pr : null;
      return {
        ...base,
        question: "Try again?",
        said: `${name} stopped${rounds}. Shall I try again?`,
        options: [
          { id: "retry", label: "Try again", primary: true },
          ...(kind === "retry_or_dismiss" ? [{ id: "dismiss", label: "Drop it" }] : []),
          ...(pr ? [{ id: "open", label: "See the pull request", opens: true }] : []),
        ],
        calls: {
          retry: { do: "retry", ...target },
          ...(kind === "retry_or_dismiss" ? { dismiss: { do: "dismiss", ...target } } : {}),
          ...(pr
            ? {
                open: {
                  do: "open",
                  page: {
                    kind: "pull_request",
                    prId: githubPrId(item.projectId, pr.number),
                    canMerge: false,
                  },
                },
              }
            : {}),
        },
      };
    }
    case "approve_spec":
      return { ...base, ...specAsk(name, target, itemPage, known) };
    case "answer":
      // The inbox hasn't said yet what it asks: its conversation always has it.
      return {
        ...base,
        unsure: true,
        question: label,
        said: `${name} waits for your answer.`,
        ...open(
          "Open the conversation",
          item.activeSessionId ? { kind: "session", sessionId: item.activeSessionId } : itemPage,
        ),
      };
  }
}

/** A spec is approved here only when all of it can be read here. */
function specAsk(
  name: string,
  target: { projectId: Id; itemId: Id },
  page: DenPage,
  { spec, specFailed }: { spec?: OpenSpec; specFailed?: boolean },
): Partial<LiveNeed> & Pick<LiveNeed, "question" | "said" | "options" | "calls"> {
  const question = "Shall it be built this way, or what should change?";
  const said = `The plan for ${name} is ready. ${question}`;
  const criteria = spec?.criteria.map((c) => `• ${plainText(c)}`) ?? [];
  const text = [
    spec ? plainText(spec.details ?? spec.summary) : "",
    ...(criteria.length > 0 ? [["Done when:", ...criteria].join("\n")] : []),
  ].join("\n\n");
  if (!spec || text.length > READABLE) {
    return {
      question,
      said,
      detail: spec ? plainText(spec.summary) : null,
      loading: !spec && !specFailed,
      ...open("Read the whole plan", spec ? { kind: "spec", ...target, spec } : page),
    };
  }
  const { version } = spec;
  return {
    id: `approve_spec:${target.itemId}:${version}`,
    question,
    said,
    detail: text,
    options: [{ id: "approve", label: "Build it", primary: true }],
    calls: { approve: { do: "approve_spec", ...target, version } },
    freeText: true,
    // A plain yes says nothing to change, and only the option's own words approve.
    write: (feedback) =>
      agrees(feedback)
        ? { problem: 'To approve it, choose "Build it". Anything else is what should change.' }
        : {
            do: "change_spec",
            ...target,
            version,
            feedback: feedback.slice(0, SPEC_FEEDBACK_MAX),
          },
  };
}

/** What a new project is asked first. Any words answer it, and its project manager gets them. */
export const NEW_PROJECT: LiveNeed = {
  id: "new-project",
  kind: "question",
  workId: null,
  asker: null,
  projectId: null,
  question: "What would you like to build?",
  said: "What would you like to build?",
  detail: "A sentence or two is enough. Its project manager asks what else it needs to know.",
  takesAll: true,
  hint: "A game, a website, an app",
  options: [{ id: "leave", label: "Not now" }],
  calls: {},
  freeText: true,
  write: null,
  since: 0,
  loading: false,
};

/** Then what it is called; `suggested`: a name out of the person's own words. */
export const nameNeed = (suggested: string | null): LiveNeed => ({
  ...NEW_PROJECT,
  id: "new-project-name",
  question: "What shall we call it?",
  said: "What shall we call it?",
  detail: "Its folder gets the same name.",
  hint: suggested ? "Or another name" : "A name for it",
  options: [
    ...(suggested ? [{ id: "suggested", label: suggested, primary: true }] : []),
    { id: "leave", label: "Not now" },
  ],
});

export const STOP_LABELS = { drain: "Finish, then stop", now: "Stop now" };

/** The kill switch's question: which of its two ways to stop. */
export function stopNeed(inFlight: number, id: string, one: OnlyOne | null = null): DenNeed {
  return {
    id,
    kind: "stop",
    workId: null,
    question: whichStop(inFlight, one),
    detail: null,
    options: [
      { id: "drain", label: STOP_LABELS.drain, primary: true },
      { id: "now", label: STOP_LABELS.now },
    ],
    freeText: false,
  };
}

const AGREEING = ["yes", "yeah", "yep", "ok", "okay", "sure", "approve", "approved", "go ahead"];
const agrees = (text: string) => AGREEING.some((said) => sameWords(said, text));
/** A plain yes approves nothing: that takes the words of the answer that does. */
const CHOOSE = {
  problem:
    "To allow it, choose the answer that says so. Anything else is what it should do instead.",
};

/**
 * Short answers in a person's own words, by the option they pick. Never for an option that
 * approves something: that takes its exact words.
 */
const SAID_AS: Record<string, string[]> = {
  deny: ["no", "don't", "do not", "denied"],
  retry: ["retry", "yes", "yes try again", "again"],
  dismiss: ["dismiss", "drop", "dismiss it"],
  later: ["not now", "ask me later"],
};

/**
 * The option a typed sentence picks: its label, or one of the plain ways to say it. Null when it
 * is anything else, which then never settles the need by itself.
 */
export function optionSaid(need: DenNeed, text: string): string | null {
  const options = need.options.filter((o) => !o.opens);
  const exact = options.find((o) => sameWords(o.label, text));
  if (exact) return exact.id;
  const meant = options.filter((o) => SAID_AS[o.id]?.some((words) => sameWords(words, text)));
  return meant.length === 1 ? (meant[0]?.id ?? null) : null;
}
