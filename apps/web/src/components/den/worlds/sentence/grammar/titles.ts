import type { DenWork } from "../../../model/engine";
import {
  ACTS,
  CLAUSE_VERBS,
  DETERMINERS,
  isPreposition,
  JOINERS,
  NOUNS,
  OTHER_LANGUAGES,
  PERHAPS_ACTS,
} from "./lexicon";

/**
 * How a title someone wrote sits inside a sentence. Titles are messy: instructions, noun phrases,
 * whole clauses, commit prefixes, other languages, 200 characters, emoji. What this can't place
 * with confidence is quoted, so the sentence stays true and readable whatever it is given.
 */
export type TitleKind = "act" | "clause" | "noun" | "other";

/** A piece of work as a noun phrase: words that lead into it, and the words that are its own. */
export interface NounPhrase {
  lead: string;
  own: string;
}

const LONGEST = 72;
const COMMIT =
  /^(?:feat|feature|fix|docs|chore|refactor|perf|test|build|ci|style|revert)(?:\([^)]*\))?!?:\s*/i;
const LABEL =
  /^(?:\[[^\]]{1,20}\]\s*|(?:bug|feature|docs?|issue|task|request)(?:\s+report|\s+request)?\s*(?::|\s[-–])\s+)/i;
const POLITE =
  /^(?:(?:hey|hi|hello|ok|okay|so|and|also)[,\s]+)?(?:(?:please|can you|could you|would you|will you|i want to|i want you to|i'd like to|i'd like you to|we need to|we should|you should|let's)\s+)+/i;

/** Without line breaks, emoji at either end, and the full stop the sentence brings itself. */
export function tidy(title: string): string {
  return title
    .replace(/\s+/g, " ")
    .trim()
    .replace(/^(?:(?:\p{Extended_Pictographic}|\u200d|\ufe0f)\s*|[•·–—*>-]\s+)+/u, "")
    .replace(/(?:\s*(?:\p{Extended_Pictographic}|\u200d|\ufe0f))+$/u, "")
    .replace(/([^.])\.$/, "$1")
    .trim();
}

/** At most `longest` characters, cut between words. */
export function shorten(text: string, longest = LONGEST): string {
  if (text.length <= longest) return text;
  const cut = text.lastIndexOf(" ", longest - 1);
  return `${text.slice(0, cut > longest * 0.5 ? cut : longest - 1).replace(/[\s,;:.–-]+$/, "")}…`;
}

/** Lowers the first letter unless it belongs to a name or an abbreviation ("API", "iOS", "I"). */
export const lowered = (text: string): string =>
  /^[A-Z][a-z]/.test(text) || /^A\s/.test(text)
    ? (text[0] ?? "").toLowerCase() + text.slice(1)
    : text;

export function kindOf(title: string): TitleKind {
  // Several sentences, a question or something quoted already is somebody's own voice.
  if (/[:;?!"“”`|]|\.\s|\p{Extended_Pictographic}/u.test(title)) return "other";
  const words = title
    .toLowerCase()
    .replace(/’/g, "'")
    .replace(/[^\p{L}\p{N}'\s-]/gu, " ")
    .trim()
    .split(/\s+/);
  const [first = "", second = ""] = words;
  if (words.some((word) => OTHER_LANGUAGES.has(word) || /\P{ASCII}/u.test(word))) return "other";
  const startsClause = /s$/.test(second) && CLAUSE_VERBS.has(second);
  if (words.length > 1 && !startsClause) {
    if (ACTS.has(first) && !isPreposition(second)) return "act";
    if (PERHAPS_ACTS.has(first) && DETERMINERS.has(second)) return "act";
  }
  if (words.slice(1, 6).some((word) => CLAUSE_VERBS.has(word))) return "clause";
  const isPhrase = words.length < 10 && !JOINERS.has(first) && !JOINERS.has(words.at(-1) ?? "");
  const isKnown = words.slice(1).some(isPreposition) || words.some((word) => NOUNS.has(word));
  return isPhrase && isKnown ? "noun" : "other";
}

const quoted = (title: string) => {
  const text = shorten(tidy(title)).replace(/[“”"]/g, "'");
  return text ? `“${text}”` : "something without a title";
};

/** Without its commit prefix or label, when what is left can stand in a sentence by itself. */
function essence(title: string): { text: string; kind: TitleKind } {
  const whole = tidy(title);
  const bare = tidy(whole.replace(COMMIT, "").replace(LABEL, ""));
  const kind = bare ? kindOf(bare) : "other";
  // "fix: cart totals" repairs the totals, it doesn't make them.
  const isRepair = kind === "noun" && /^fix/i.test(whole);
  return kind === "other" || isRepair ? { text: whole, kind: "other" } : { text: bare, kind };
}

/**
 * Your own words for it, when one message asked for exactly this and is short enough to be said
 * back: they are what the sentence keeps. Otherwise the title it was filed with.
 */
export function ownWords(message: string | null, title: string): string {
  if (!message) return title;
  const said = tidy(message).replace(POLITE, "");
  return said.length <= 90 && ["act", "noun"].includes(kindOf(said)) ? said : title;
}

export function nounPhrase(
  work: Pick<DenWork, "title" | "type" | "source">,
  asked: string | null = null,
): NounPhrase {
  if (work.source === "you") return yours(ownWords(asked, work.title));
  const { text, kind } = essence(work.title);
  const own = lowered(shorten(text));
  if (kind === "act") {
    if (/^fix(es)? /.test(own)) return { lead: "a fix for", own: own.replace(/^fix(es)? /, "") };
    const lead = work.type === "docs" ? "a page to" : work.type === "bug" ? "a fix to" : "a way to";
    return { lead, own };
  }
  if (kind === "clause" && work.type === "bug") return { lead: "a bug where", own };
  if (kind === "noun" && work.type !== "bug") return { lead: "", own };
  return { lead: "", own: quoted(work.title) };
}

function yours(title: string): NounPhrase {
  const { text, kind } = essence(title);
  const own = lowered(shorten(text));
  // Said back by somebody else, "my" would mean the wrong person.
  if (!/\b(i|i'm|i'd|i've|my|me|mine|we|our|us)\b/i.test(text)) {
    if (kind === "act") return { lead: "your request to", own };
    if (kind === "clause") return { lead: "your report that", own };
    if (kind === "noun") return { lead: "your request for", own };
  }
  return { lead: "your request", own: quoted(title) };
}

/** The same once it has shipped. What ships is never the bug, always its fix. */
export function shippedPhrase(
  work: Pick<DenWork, "title" | "type" | "source">,
  asked: string | null = null,
): NounPhrase {
  const phrase = nounPhrase(work, asked);
  const isBug =
    /^(a bug where|your report that)$/.test(phrase.lead) ||
    (!phrase.lead && work.type === "bug" && !/^“fix/i.test(phrase.own));
  return isBug ? { ...phrase, lead: `a fix for ${phrase.lead}`.trim() } : phrase;
}

const PLAIN_DOING: Record<string, string> = {
  intake: "sizing up",
  analyze: "planning",
  reproduce: "reproducing",
  implement: "building",
  review: "reviewing",
  merge: "merging",
};

/** What is being done to it, from its agent's real tool call: "running the tests for". */
export function doingTo(work: Pick<DenWork, "doing" | "step" | "type">): string {
  const doing = lowered(tidy(work.doing ?? ""));
  if (!/^[a-z]+ing\b/.test(doing) || doing === "thinking" || doing.length > 60)
    return work.type === "docs" && work.step === "implement"
      ? "writing"
      : (PLAIN_DOING[work.step] ?? "working on");
  if (/\bfor\b/.test(doing)) return `${doing} to help with`;
  if (/^checking/.test(doing)) return `${doing} on`;
  if (/^weighing/.test(doing)) return `${doing} in`;
  return `${doing} for`;
}

/** Where it is now: "is being built". */
export function whereabouts(
  work: Pick<DenWork, "state" | "step" | "need" | "attempts" | "type">,
): string {
  if (work.state === "halted") return "is standing still";
  if (work.need || work.state === "needs" || work.state === "failed") return "is waiting for you";
  if (work.state === "checking") return "is waiting for its last checks";
  if (work.state === "waiting")
    return work.step === "intake" ? "has just come in" : "is waiting for a free agent";
  if (work.step === "implement") {
    if (work.attempts) return "is being built again after review";
    return work.type === "docs" ? "is being written" : "is being built";
  }
  const steps: Record<string, string> = {
    intake: "is being sized up",
    analyze: "is being planned",
    reproduce: "is being reproduced",
    review: "is being reviewed",
    merge: "is being merged",
  };
  return steps[work.step] ?? "is under way";
}
