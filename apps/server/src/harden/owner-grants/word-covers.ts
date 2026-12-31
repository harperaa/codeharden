import type { OwnerGrantCover, OwnerNamed } from "@codeden/contracts";
import { allNamed, factoryNamed, pullsNamed } from "./named-words";
import {
  type Clause,
  clausesOf,
  isOneLine,
  type Sentence,
  sentencesOf,
  withoutQuoted,
} from "./owner-text";
import * as W from "./word-list";

/**
 * What the owner's words give a manager (`docs/codeharden-owner-grants.md`, "What your words
 * give"). By default an instruction counts, in any words: it gives merging and approvals, and
 * with words for a release or for carrying on to the end also the release and settings. What
 * costs money or opens something up must be named as the thing to change. A question, a request
 * to read, explain or plan, and what someone else says give nothing; "don't …" takes away what
 * it names. What must be named counts only in a message of a single line. The words are in
 * `word-list.ts`. A message is read here once: what it gives and names is kept with the turn
 * and the grant, and never worked out again from the quote that is kept for showing.
 */

/** A longer sentence is no instruction anyone wrote by hand. */
const MAX_SENTENCE = 2000;
/** A yes to a longer question gives nothing: what it agreed to couldn't be shown with it. */
const MAX_QUESTION = 1500;
/** The last few messages read: every check in a turn asks about the same ones. */
const KEPT = 20;

export interface OwnerReading {
  /** The owner's own sentences, each with what it gives and names. */
  sentences: (Sentence & { covers: OwnerGrantCover[]; named: OwnerNamed })[];
  /** What the message says not to do, wherever it says it. */
  refused: OwnerGrantCover[];
  /** Pull requests it says to leave out ("don't merge #12"). */
  leftOut: number[];
  /** The manager's question a plain yes answers; null when it is no such yes. */
  yesTo: string | null;
}

interface Read {
  covers: OwnerGrantCover[];
  refused: OwnerGrantCover[];
  leftOut: number[];
  /** What follows in the message is someone else's text. */
  others: boolean;
}

// --- someone else's text ------------------------------------------------------------------------

/**
 * Whether what comes after this and a colon is someone else's: "The issue says", "Title". A name
 * looks like any other label, so a label that isn't known for the owner's own is "maybe".
 */
function leadsIn(head: string, shown: string, first: boolean): "yes" | "maybe" | "no" {
  const text = W.strip(head);
  const last = text.split(/[,;]\s/).at(-1) ?? text;
  if (W.OWN_REPORT.test(last)) return "no";
  if (W.REPORTS.test(last) || W.LEADS_IN.test(last)) return "yes";
  if (!first || text === "" || W.OWN_LABEL.test(text) || W.BUG_LABEL.test(text)) return "no";
  if (W.HEADER.test(text)) return "yes";
  const name = /^(?:[-*+•] )?\p{Lu}[\p{L}\p{N}_.'-]*(?: [\p{Lu}(][^:]*)?$/u.test(shown);
  return name && instructed(text, null, false).length === 0 ? "maybe" : "no";
}

/** The owner's part of a sentence, up to where someone else's begins, and what may be theirs. */
function ownPart(s: Pick<Sentence, "text" | "read">): { own: string; rest: string | null } {
  let first = true;
  for (const m of s.read.slice(0, MAX_SENTENCE).matchAll(/:(?=\s|$)/g)) {
    const own = s.read.slice(0, m.index);
    const found = leadsIn(own, s.text.slice(0, s.text.indexOf(":")), first);
    if (found !== "no") return { own, rest: found === "maybe" ? s.read.slice(m.index + 1) : "" };
    first = false;
  }
  return { own: s.read, rest: null };
}

// --- one instruction ----------------------------------------------------------------------------

/** "If it is fine merge it": what to do then; a condition alone is no instruction. */
function afterCondition(text: string): string {
  if (!W.CONDITION.test(text)) return text;
  const at = W.ACTS.exec(text)?.index;
  return at === undefined ? "" : text.slice(at);
}

/** What one instruction gives; empty when it is none. */
function instructed(text: string, next: Clause | null, spokeOfSettings: boolean) {
  if (W.ANYTHING_I_CAN.test(text)) return [...W.EVERYTHING];
  const out: OwnerGrantCover[] = [];
  if (W.NEEDED_SETTINGS.test(text) || (spokeOfSettings && W.DOES_THAT.test(text))) {
    return [...out, "settings" as const];
  }
  const wish = W.WANTS.exec(text);
  const wanted = wish ? (wish[1] ?? wish[2] ?? "") : null;
  const phrase = wanted ?? text;
  const on = W.GOES_ON.exec(text);
  if (on) {
    const what = (on[1] ?? "").trim();
    // "Go ahead and read it" asks to read it.
    const andThen = what === "" && next?.joined === "and" && !next.apart;
    if (andThen && instructed(W.strip(next.text), null, false).length === 0) return out;
    if (W.LOOKING.test(what)) return out;
    out.push(...W.CARRY);
  } else if (
    W.RESUMES.test(text) ||
    W.CARRIES.some((p) => p.test(phrase)) ||
    (wanted && W.WISHED_CARRIED.test(wanted))
  ) {
    out.push(...W.CARRY);
  }
  if (W.DEPLOYS.some((p) => p.test(phrase)) || (wanted && W.WISHED_DEPLOYED.test(wanted))) {
    out.push("deploy", "settings", "approvals");
  }
  if (out.length === 0) {
    if (W.APPROVES.test(text)) return ["approvals" as const, ...W.named(text)];
    if (W.LOOK.test(text)) return out;
    const need = W.REPORTS.test(text) ? null : W.needs(text);
    if (need) out.push(...(need[1] ? W.CARRY : W.WORK), ...(need[3] ? ["deploy" as const] : []));
    else if (wanted && !W.WANTS_TO_KNOW.test(wanted) && !W.WRITES_DOWN.test(`make ${wanted}`)) {
      out.push(...W.WORK);
    }
  }
  const strict = W.strictCovers(text);
  const works = out.length > 0;
  out.push(...strict);
  if (!works && (strict.length > 0 || W.isSetting(text))) {
    out.push("settings", ...W.looserSettings(text));
    // Changing protected files is work on the repository; the others are settings of the app.
    if (strict.includes("protected_areas")) out.push(...W.WORK);
    if (strict.includes("full_access")) out.push("approvals");
    return out;
  }
  if (!works && W.mayBeSetting(text)) out.push("settings");
  if (!works && W.isWork(text)) out.push(...W.WORK);
  if (out.length > 0 && W.WITH_BUDGET.test(text)) out.push("budget");
  return out;
}

// --- one sentence -------------------------------------------------------------------------------

const NUMBERS = /(?:#|\b(?:prs?|pull requests?|merge|merging) )(\d+)\b|^(\d+)$/g;
const LATER: ReadonlySet<string> = new Set(["until", "unless", "before", "after"]);

/** A "don't" that may still hold in the next part. */
interface SaidNo {
  kind: "not" | "soft" | "part";
  /** The verb had no object of its own: "don't merge and release it". */
  bare: boolean;
}

/** Whether a "don't" still holds here: "don't merge or release it", "without merging, releasing". */
function goesOn({ joined, apart }: Clause, text: string, no: SaidNo): boolean {
  if (joined === "or" || joined === "nor") return true;
  if (joined !== "" && joined !== "and") return false;
  if (joined === "and" && /^(?:the|any|my|our|its|#)/.test(text)) return true;
  const bare = !text.includes(" ");
  if (no.kind === "soft") return false;
  if (no.kind === "part") return bare || /^\w+ing\b/.test(text);
  return bare || (joined === "and" && !apart && no.bare);
}

/** The owner says not to do what `about` names; `next` is what comes after it. */
function refuse(out: Read, about: string, next: Clause | undefined): void {
  // "Don't merge until CI is green" is about when; "until I say so" is a no.
  const when = next && LATER.has(next.joined) && next.joined !== "after";
  if (when && !/\b(?:i|me|my|we)\b/.test(next.text)) return;
  if (W.ALL_OF_IT.test(about)) out.refused.push(...W.EVERYTHING);
  if (W.NOT_YET.test(about)) out.refused.push(...out.covers);
  const what = W.named(about).filter(
    (c) => c !== "approvals" || /\b(?:approve|answer)/.test(about),
  );
  const numbers = [...about.matchAll(NUMBERS)].map((m) => Number(m[1] ?? m[2]));
  if (numbers.length > 0 && what.every((c) => c === "merge")) out.leftOut.push(...numbers);
  else out.refused.push(...what);
}

/** "Outline …", "prepare a plan to …", "I want a plan to …". */
function plans(text: string): boolean {
  const wish = W.WANTS.exec(text);
  return W.PLANS.test(wish ? `make ${wish[1] ?? wish[2] ?? ""}` : text);
}

function readSentence(sentence: Pick<Sentence, "text" | "read">): Read {
  const out: Read = { covers: [], refused: [], leftOut: [], others: false };
  const { own, rest } = ownPart(sentence);
  out.others = rest !== null;
  if (sentence.read.length > MAX_SENTENCE) return out;
  // After a label that may be a name, only what is said not to do counts.
  if (rest) Object.assign(out, { ...readSentence({ text: rest, read: rest }), covers: [] });
  out.others = rest !== null;
  const clauses = clausesOf(own);
  const opening = clauses.map((c) => W.strip(c.text)).find((t) => t !== "") ?? "";
  if ((rest === null && /\?[\s"')*_]*$/.test(own)) || W.ASKS.test(opening)) {
    out.others = out.others || W.POINTS_BELOW.test(own);
    return out;
  }

  let looking = false;
  let looked = false;
  let blocked = false;
  /** The sentence is about a plan; "doing": one of doing something, so "then" is part of it. */
  let plan: "plain" | "doing" | null = null;
  /** After a look, "before we merge": what "and" adds is about when too. */
  let when = false;
  let settings = false;
  let wished = false;
  let waits = false;
  let asksMe = false;
  let no: SaidNo | null = null;
  for (const [i, clause] of clauses.entries()) {
    const text = W.strip(afterCondition(clause.text));
    const next = clauses[i + 1];
    const spoke: boolean = settings;
    settings = settings || W.SPEAKS_OF_SETTINGS.test(clause.text);
    if (no === null && W.WAITS_FOR_ME.test(`${clause.joined} ${clause.text}`)) {
      if (W.named(clause.text).length > 0) refuse(out, clause.text, undefined);
      else waits = true;
      continue;
    }
    if (text === "") continue;
    const askedMe: boolean = asksMe;
    asksMe = W.ASKS_ME.test(text);
    if (W.THEMSELVES.test(text) || (askedMe && clause.joined === "before")) {
      refuse(out, text, undefined);
      continue;
    }
    const limit = W.NOT.exec(text);
    // "All but #12", "everything except the docs".
    const leavesOut =
      W.LEAVES_OUT.has(clause.joined) || (clause.joined === "but" && /^(?:#|pr )?\d/.test(text));
    const still: boolean = no !== null && !W.TURNS.test(clause.text) && goesOn(clause, text, no);
    if (limit || leavesOut || still) {
      const about = limit ? text.slice(limit[0].length) : text;
      if (limit) no = { kind: W.SOFT_NOT.test(text) ? "soft" : "not", bare: !/\s/.test(about) };
      else if (leavesOut) no = { kind: "part", bare: false };
      if (about === "" || W.NOT_A_LIMIT.test(about)) {
        no = null;
        if (/^stop\b/.test(about) && next?.joined === "until") out.covers.push(...W.CARRY);
      } else refuse(out, about, next);
      continue;
    }
    no = null;
    if (blocked) continue;
    if (W.STOPS.test(text)) {
      out.refused.push(...W.EVERYTHING);
      continue;
    }
    const nothing = W.VERB_NOTHING.exec(text)?.[1];
    if (nothing) {
      refuse(out, nothing === "do" ? "do nothing" : nothing, next);
      continue;
    }
    if (LATER.has(clause.joined)) {
      when = looking;
      continue;
    }
    if (when && !clause.apart && (clause.joined === "and" || clause.joined === "or")) continue;
    when = false;
    if (plan === null && out.covers.length === 0 && plans(text)) {
      plan = W.PLAN_OF_DOING.test(text) ? "doing" : "plain";
      looking = true;
      looked = true;
      continue;
    }
    if (plan !== null) {
      if (clause.joined !== "then" || (plan === "doing" && !clause.apart)) continue;
      plan = null;
    }
    const more = /^(?:even|plus|incl)\s+/;
    if (clause.joined === "including" || more.test(text)) {
      if (out.covers.length > 0) {
        out.covers.push(...W.strictCovers(`change ${text.replace(more, "")}`));
      }
      continue;
    }
    if (looking && clause.joined === "then") looking = false;
    if (wished && W.WISHED_TOO.test(text)) out.covers.push(...W.CARRY);
    if (out.covers.length > 0 && W.BUDGET_BESIDE.test(text)) out.covers.push("settings", "budget");
    wished = W.WANTS.test(text) || W.GETS.test(text) || wished;
    const given =
      looking && !W.ON_SOMETHING.test(text) ? [] : instructed(text, next ?? null, spoke);
    if (given.length > 0) {
      out.covers.push(...given);
      looking = false;
    } else if (W.LOOK.test(text)) {
      looking = true;
      looked = true;
      // "Tell me how to merge and release it" is about both.
      const then = next?.joined === "then" && !/\b(?:how|why|what)\b/.test(text);
      blocked = W.OPENS_A_QUESTION.test(text) && !then;
    } else if (W.REPORTS.test(text) && !W.OWN_REPORT.test(text)) {
      blocked = true;
    } else {
      const not = W.NOT_TO.exec(text);
      if (not) refuse(out, text.slice(not[0].length), next);
    }
  }
  if (waits) {
    const what = W.named(own);
    out.refused.push(...(what.length > 0 ? what : out.covers));
    out.covers = [];
  }
  if (out.covers.length > 0) return out;
  const theirs = W.REPORTS.test(own) && !W.OWN_REPORT.test(opening);
  out.others =
    out.others ||
    (looked && (W.POINTS_BELOW.test(own) || own.endsWith(":"))) ||
    (theirs && W.ENDS_ON_THIS.test(own)) ||
    (W.HERE_IS.test(opening) && (theirs || W.LEADS_IN.test(own.replace(/[\s.:\u2026]+$/, ""))));
  return out;
}

// --- what must be named -------------------------------------------------------------------------

const WORK_COVERS: ReadonlySet<OwnerGrantCover> = new Set(W.CARRY);

/**
 * The part of a sentence that may name what costs money or opens something up, a change of the
 * factory, a pull request or an author. That counts only when the whole message is one line, so
 * nothing pasted below the owner's words is taken for theirs, and there only up to a colon or a
 * dash, unless what stands before it is plainly their own.
 */
function namingPart(read: string): string {
  if (read.length > MAX_SENTENCE) return "";
  let from = 0;
  for (const m of read.matchAll(/:(?=\s|$)|(?<=\s)[-\u2013\u2014]+(?=\s|$)|\u2014/g)) {
    if (!W.OWN_COLON.test(W.strip(read.slice(from, m.index).trim()))) return read.slice(0, m.index);
    from = m.index + m[0].length;
  }
  return read;
}

/** What a sentence gives, and names in its `naming` part; null: nothing in it may name. */
function placed(sentence: Sentence, read: Read, naming: string | null) {
  const works = read.covers.filter((c) => WORK_COVERS.has(c));
  if (naming === null) return { covers: works, named: {} };
  const { covers } = naming === sentence.read ? read : readSentence({ text: naming, read: naming });
  return {
    covers: [...works, ...covers.filter((c) => !WORK_COVERS.has(c))],
    named: allNamed([pullsNamed(naming), factoryNamed(naming, covers)]),
  };
}

// --- a yes --------------------------------------------------------------------------------------

const isYes = (c: Clause) => W.YES.test(c.text) || W.YES_TO_ALL.test(c.text);

/** A plain yes, alone or as the first sentence ("Yes, please. But don't deploy."). */
function plainYes(sentences: readonly Sentence[]): "last" | "all" | null {
  const clauses = clausesOf(sentences[0]?.read ?? "");
  const [head, ...rest] = clauses;
  if (!head || !isYes(head)) return null;
  const limits = (c: Clause) => (c.apart || c.joined === "but") && W.NOT.test(W.strip(c.text));
  if (!rest.every((c) => isYes(c) || limits(c))) return null;
  return clauses.some((c) => W.YES_TO_ALL.test(c.text)) ? "all" : "last";
}

/** What a yes to a question gives: what it offers to do, read as an instruction. */
function agreed(question: Sentence): OwnerGrantCover[] {
  const text = question.read.replace(/[?\s"')*_]+$/, "");
  const offer = W.OFFERS.exec(text);
  const rest = offer ? text.slice(offer.index + offer[0].length) : text;
  const { covers, refused } = readSentence({ text: rest, read: rest });
  // "Do you approve the release?" names it without a verb.
  const found = offer && covers.length === 0 && /^(?:the|this|that|a) /.test(rest);
  const about = found ? W.named(rest) : [];
  const given = about.length === 0 ? covers : [...about, ...W.WORK];
  if (about.includes("release")) given.push(...W.CARRY);
  return given.filter((c) => !refused.includes(c));
}

// --- the whole message --------------------------------------------------------------------------

function readAll(text: string, asked: string | null): OwnerReading {
  const all = sentencesOf(text);
  const yes = asked === null ? null : plainYes(all);
  const asks = yes ? sentencesOf(asked ?? "").filter((s) => /\?[\s"')*_]*$/.test(s.read)) : [];
  const questions = yes === "last" ? asks.slice(-1) : asks;
  const shown = questions.map((q) => withoutQuoted(q.text)).join(" ");
  const yesTo = shown !== "" && shown.length <= MAX_QUESTION ? shown : null;

  const refused = new Set<OwnerGrantCover>();
  const leftOut = new Set<number>();
  let others = false;
  let naming = isOneLine(text);
  const sentences = all.map((sentence, index) => {
    if (others) return { ...sentence, covers: [], named: {} };
    const read = readSentence(sentence);
    for (const cover of read.refused) refused.add(cover);
    for (const number of read.leftOut) leftOut.add(number);
    others = read.others;
    const part = naming ? namingPart(sentence.read) : null;
    naming = part === sentence.read;
    const own = placed(sentence, read, part);
    if (index > 0 || yes === null || asks.length === 0) {
      return { ...sentence, covers: [...new Set(own.covers)], named: own.named };
    }
    // As an answer, "go ahead" is only as much as what was asked. It is the manager's own
    // question, so where a thing stands in it doesn't matter; "yes, but …" names no change.
    const settled = yesTo === null ? [] : questions;
    const answer = settled.flatMap(agreed);
    const plain = clausesOf(sentence.read).every(isYes);
    const named = settled.flatMap((q) => [
      pullsNamed(q.read),
      ...(plain ? [factoryNamed(q.read, "agreed")] : []),
    ]);
    return {
      ...sentence,
      covers: [...new Set(yes === "all" ? [...own.covers, ...answer] : answer)],
      named: allNamed([own.named, ...named]),
    };
  });
  return { sentences, refused: [...refused], leftOut: [...leftOut], yesTo };
}

const known = new Map<string, OwnerReading>();

/** Everything the owner's text gives and takes away. `asked`: the manager's message it answers. */
export function readOwner(text: string, asked: string | null = null): OwnerReading {
  const key = JSON.stringify([text, asked]);
  const reading = known.get(key) ?? readAll(text, asked);
  known.delete(key);
  known.set(key, reading);
  if (known.size > KEPT) known.delete(known.keys().next().value as string);
  return reading;
}
