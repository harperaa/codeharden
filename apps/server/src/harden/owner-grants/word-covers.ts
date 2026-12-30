import type { OwnerGrantCover } from "@codeden/contracts";
import { type Clause, clausesOf, type Sentence, sentencesOf } from "./owner-text";

/**
 * What the owner's words give a manager: the one word list (`docs/codeharden-owner-grants.md`,
 * "What your words give"). An instruction to carry work through gives merging, the release,
 * settings and approvals. A budget, trusted authors, deploys, protected areas and Full access
 * need words that name them, or words that name everything. A question, a request to read or
 * explain, and what someone else says give nothing; "don't …" takes away what it names. It reads
 * words, not meaning: when it can't tell, it gives nothing, and one question to the owner settles
 * it (`WORDS_NEEDED`).
 */

export const CARRY: readonly OwnerGrantCover[] = ["merge", "release", "settings", "approvals"];
const EVERYTHING: readonly OwnerGrantCover[] = [
  ...CARRY,
  "deploy",
  "protected_areas",
  "budget",
  "trusted_authors",
  "full_access",
];

/** For a refusal: words that give each cover. */
export const WORDS_NEEDED: Readonly<Record<OwnerGrantCover, string>> = {
  merge: "“merge it” or “finish it”",
  release: "“release it” or “finish it”",
  settings: "“change whatever setting is needed” or “finish it”",
  approvals: "“approve it” or “finish it”",
  deploy: "“deploy it”",
  protected_areas: "“change the protected files” or “update the vision”",
  budget: "“raise the budget”",
  trusted_authors: "“add @name to the trusted authors”",
  full_access: "“give it Full access”",
};

// --- nouns -------------------------------------------------------------------------------------

/** After "release", "merge" or "deploy": the word is part of a name, not something to do. */
const THING =
  "(?!\\s+(?:notes?|docs?|documentation|pages?|process|workflows?|tags?|branch|dates?|version(?!\\s+v?\\d)|numbers?|candidates?|scripts?|jobs?|steps?|plans?|lists?|trains?|pipelines?|buttons?|conflicts?|queues?|commits?|policy|checks?|rules?|requests?|schedule|history|channels?|manager|status|blockers?|errors?|logs?|changes|settings?|code|is|are|was|were|has|had|failed|fails|broke|looks|seems|needs|takes|took|went)\\b)";
/** After "budget" or "price": a part of a product, not the owner's money. */
const PRODUCT =
  "(?!\\s+(?:pages?|views?|charts?|cards?|labels?|code|bugs?|tests?|components?|files?|docs?|buttons?|sections?|screens?|tables?|forms?|fields?|modules?|features?|fix|changes?)\\b)";
const re = (source: string) => new RegExp(source);

const NAMES: Readonly<Record<OwnerGrantCover, RegExp>> = {
  merge: re(`\\bmerg(?:e|es|ed|ing)\\b${THING}|\\bauto-?merg(?:e|ing)\\b`),
  release: re(`\\b(?:releas(?:e|es|ed|ing)|publish(?:ing|ed)?|ship(?:ping|ped)?)\\b${THING}`),
  deploy: re(`\\b(?:deploy(?:s|ed|ing|ments?)?|production)\\b${THING}|\\broll(?:ing)? out\\b`),
  settings: /\bsettings?\b/,
  approvals:
    /\bapprov(?:e|ing|als?)\b|\bpermission levels?\b|\banswer(?:ing)? (?:the |its |their )?cards?\b/,
  protected_areas: /\bprotected (?:areas?|paths?|files?)\b|\bvision\b/,
  budget: re(`\\b(?:budgets?|spend(?:ing)?|prices?)\\b${PRODUCT}|[$€£]\\s?\\d`),
  trusted_authors:
    /\btrusted (?:authors?|list|people|contributors?)\b|^trust (?!me\b|us\b|your|it\b|that\b|this\b|the\b)@?\w/,
  full_access:
    /\bfull (?:access|permissions?|autonomy|control|level)\b|\b(?:to|at|on|with) full$|\bpermission level\b.{0,20}\bfull\b/,
};

const named = (text: string): OwnerGrantCover[] =>
  EVERYTHING.filter((cover) => NAMES[cover].test(text));

// --- verbs -------------------------------------------------------------------------------------

/** What may stand in front of an instruction without changing it. */
const LEAD =
  /^(?:[-*+•]|\[[ x]\]|\d{1,3}[.)]|and|but|then|so|also|now|next|first|finally|please|pls|kindly|ok(?:ay)?|yes|yep|yeah|sure|great|thanks|thank you|hi|hey|hello|just|simply|feel free to|make sure (?:to|you)|be sure to|remember to|(?:do not|don't) (?:forget|hesitate) to|let's|let us|you (?:can|may|should|must|need to|have to|are allowed to)|i(?: really| also| just)? (?:want|need|'d like|would like|expect)(?: you| the orchestrator| the pm| the project manager)? to|i'd like(?: you)? to|we (?:need|want|have) to|(?:the )?(?:orchestrator|pm|project manager) (?:can|may|should|must)|be able to)(?!['\w])[\s,]*/;

const strip = (text: string): string => {
  let rest = text;
  for (let next = rest.replace(LEAD, ""); next !== rest; next = rest.replace(LEAD, "")) rest = next;
  return rest;
};

const NOT =
  /^(?:do not|don't|dont|never|not?|skip|avoid|leave|keep (?!working|going)|hold off(?: on)?|cannot|can't|nothing|i(?:'d)? (?:do not|don't|dont) (?:want|think)|i want you not to|(?:you |we )?(?:must|may|should|can|could|shall)(?: not|n't)|stop (?=merg|releas|deploy|publish))(?!['\w])\s*/;
/** "Don't stop until", "don't ask me": not a limit on the work. */
const NOT_A_LIMIT = /^(?:stop|wait|ask|come back|bother|worry|need|more)\b/;
/** Joining words that leave out what follows. */
const LEAVES_OUT = new Set(["without", "except", "instead of", "rather than"]);

const LOOK =
  /^(?:read|look|see|check|explain|describe|tell|show|list|summari[sz]e|review|find out|figure out|investigate|analy[sz]e|think|consider|compare|let me know|give me|report|ask|wonder|i wonder|i think|verify|study|research|plan|draft|propose|suggest|help me understand|what|why|how|who|which|where|whether)\b/;
const OPENS_A_QUESTION = /\b(?:how|why|what|which|who|where|whether|if|when)\b/;
/** Someone else's words, told by the owner. */
const REPORTS =
  /\b(?:says?|said|asks?|asked|writes?|wrote|claims?|claimed|suggests?|suggested|reported|proposes?|proposed|wants|told|tells|reads)\b/;
const ASKS =
  /^(?:can|could|would|will|is|are|do (?:you|we|i)|does|did|should|shall|has|have (?:you|we)|why|how|who|which|where|what(?!ever))\b/;

/** After a look, an instruction is one only when it names what to act on. */
const ON_SOMETHING =
  /^\S+(?: ahead)?(?: (?:it|them|this|that|these|those|the|a|an|all|any|every\w*|both|my|our|pr|pull|#?\d+|#\S+)\b| #\d|$)/;

const CARRY_VERB = re(
  `^(?:re-?)?(?:(?:release|ship|merge|publish)\\b${THING}|(?:finish|fix|land|wrap up)\\b(?!\\s+(?:is|was|failed|line)\\b)|complete\\b(?!\\s+(?:lists?|guide|set|rewrite|history|overview|picture)\\b))`,
);
const OBJECT =
  "(?:it|this|that|them|these|those|everything|all|(?:pr |pull request )?#?\\d+|(?:the|this|that|these|those|my|our|all|both)(?:\\s+[^\\s]+){1,6}?)";
const ENDS = "(?:in|out|through)(?:\\s+(?:now|today|tonight|please|too|as well))?$";
const DONE = "released|shipped|merged|finished|completed|fixed|published|landed|done";
const THROUGH = "through\\b|to completion\\b|to the end\\b|over the line\\b|to the finish\\b";
const CARRY_PHRASES: readonly RegExp[] = [
  /^go ahead(?: with (?:it|this|that|the)\b|$)/,
  /^(?:do )?whatever it takes$/,
  re(`^(?:work|see|carry|take|follow|drive|bring|push)\\s+(?:on\\s+)?${OBJECT}\\s+(?:${THROUGH})`),
  re(`^(?:get|bring|push|have)\\s+${OBJECT}\\s+(?:(?:${DONE})\\b|${ENDS})`),
  re(`^be (?:${DONE})\\b`),
  re(
    `^(?:i|we)(?: really| just)?(?: want| need|'d like| would like| expect)\\s+${OBJECT}\\s+(?:(?:to be )?(?:${DONE})\\b|(?:worked|seen|carried|taken|driven)\\s+(?:all the way )?(?:${THROUGH})|${ENDS})`,
  ),
  re(
    `^(?:do|make|cut|run|start|create|prepare)\\s+(?:(?:the|a|an|another|this|next|new|final|npm|patch|minor|major)\\s+){1,4}(?:release|publish)\\b${THING}`,
  ),
];
const LIVE = "(?:to (?:production|prod)|live)\\b";
const DEPLOY_PHRASES: readonly RegExp[] = [
  re(`^(?:re)?deploy\\b${THING}`),
  /^roll (?:it |this |them |the \S+ )?out\b/,
  re(`^(?:push|ship|release|get|put|take|bring|promote)\\s+${OBJECT}\\s+(?:deployed\\b|${LIVE})`),
  re(
    `^(?:i|we)(?: want| need|'d like| would like)\\s+${OBJECT}\\s+(?:(?:to be )?deployed\\b|${LIVE})`,
  ),
];
const WITH_BUDGET = re(
  `\\bwith (?:an? |up to |the )?(?:\\w+ )?(?:budget\\b${PRODUCT}|[$€£]\\s?\\d)`,
);
const ANYTHING_I_CAN =
  /^(?:change|do|use|adjust|set|touch|edit) (?:anything|everything|whatever)\b.{0,60}?\bi (?:can|could|may|am able to)\b/;

const SWITCHES =
  /^(?:switch|turn|enable|disable|activate|deactivate|pin|unpin|archive|unarchive|pause|resume|dismiss|mute|rename)\b/;
const CHANGES =
  /^(?:set|change|raise|lower|increase|decrease|double|bump|lift|reduce|adjust|update|edit|modify|touch|write|save|allow|permit|let|give|use|run|reset|make|put|add|include|remove|drop|limit|start|stop|move|trust)\b/;
const SETTING_THING =
  /\b(?:settings?|factory|modes?|limits?|agents? at once|sessions?|permissions?|levels?|providers?|automations?|kill switch|require ci|ci|reviews?|sandbox(?:es)?|previews?|theme|notifications?|inbox|timezone|defaults?)\b/;
const NEEDED =
  /^(?:change |use |adjust |set )?(?:whatever|any|whichever) settings?\b|^(?:change|adjust) (?:what|whatever|anything) you (?:need|have|want)\b/;
const DOES_THAT =
  /^(?:do (?:that|it|so)|change (?:it|that|them)|adjust (?:it|that|them)|so be it)\b/;
const APPROVES = /^(?:approve|accept)\b|^(?:answer|allow)\b.*\b(?:cards?|approvals?|once)\b/;

/** Words of a change that only takes back or lowers, which needs no such cover. */
const LESS = /\b(?:off|disable|deactivate|lower|reduce|decrease|limit|pause|stop|remove|drop)\b/;
const FEWER_CHECKS = /\b(?:require ci|ci|reviews?|verification)\b/;
/** Switches that let agents do more, asked for by their own name. */
const LOOSER_BY_NAME =
  /\b(?:app preview|antigravity|audit command|on this computer|to (?:auto|supervised))\b/;

/** What a changed setting is about, when it is one that needs a cover of its own. */
function namedByChange(text: string): OwnerGrantCover[] {
  const less = LESS.test(text);
  const out = named(text).filter((cover) => {
    if (cover === "budget") return !/^(?:lower|reduce|decrease|limit)\b/.test(text);
    if (cover === "protected_areas") return !/^(?:add|include|put)\b/.test(text);
    if (cover === "release") return false;
    return cover === "settings" || !less;
  });
  if ((less && FEWER_CHECKS.test(text)) || /\bmerge policy\b.*\bfast\b/.test(text)) {
    out.push("merge");
  }
  if (/\bmore (?:sandboxes|runners|images)\b/.test(text)) out.push("budget");
  if (!less && LOOSER_BY_NAME.test(text)) out.push("approvals");
  return out;
}

/** What one instruction gives; empty when it is none. */
function instructed(raw: string, before: readonly Clause[], next: Clause | undefined) {
  const text = strip(raw);
  if (ANYTHING_I_CAN.test(text)) return [...EVERYTHING];
  const out: OwnerGrantCover[] = [];
  const untilDone = next?.joined === "until" && /^(?:work|keep|carry on|continue)\b/.test(text);
  // "Go ahead and read it" asks to read it.
  const andThen = /^go ahead$/.test(text) && next?.joined === "and" && !next.apart;
  const phrase = [text, raw].some((t) => CARRY_PHRASES.some((p) => p.test(t)));
  // "See this through" carries work; every other look gives nothing.
  if (!phrase && LOOK.test(text)) return [];
  if (CARRY_VERB.test(text) || untilDone || (phrase && !andThen)) {
    out.push(...CARRY);
    if (NAMES.protected_areas.test(text)) out.push("protected_areas");
    if (WITH_BUDGET.test(text)) out.push("budget");
  }
  if ([text, raw].some((t) => DEPLOY_PHRASES.some((p) => p.test(t)))) {
    out.push("deploy", "settings", "approvals");
  }
  const spends = /^spend\b/.test(text);
  if (SWITCHES.test(text) || CHANGES.test(text) || spends) {
    const about = namedByChange(text);
    if (
      SWITCHES.test(text) ||
      SETTING_THING.test(text) ||
      named(text).length > 0 ||
      about.length > 0
    ) {
      out.push("settings", ...about);
      if (about.includes("full_access")) out.push("approvals");
    }
  }
  const spokeOfSettings = before.some((c) => NAMES.settings.test(c.text));
  if (NEEDED.test(text) || (DOES_THAT.test(text) && spokeOfSettings)) out.push("settings");
  if (APPROVES.test(text)) out.push("approvals", ...named(text));
  return out;
}

export interface OwnerReading {
  /** The owner's own sentences, each with what it gives. */
  sentences: { text: string; covers: OwnerGrantCover[] }[];
  /** What the message says not to do, wherever it says it. */
  refused: OwnerGrantCover[];
}

const YES =
  /^(?:yes|yep|yeah|y|ok|okay|sure|correct|agreed|approved?|absolutely|definitely|of course|go ahead|go for it|do it|do that|do so|please do|please|sounds good|all of it|both|thanks|thank you)$/;

/** A plain yes, alone or as the first sentence ("Yes, please. But don't deploy."). */
export function isPlainYes(text: string): boolean {
  const [first] = sentencesOf(text);
  if (!first) return false;
  const clauses = clausesOf(first.text);
  const [head, ...rest] = clauses;
  if (!head || !YES.test(head.text)) return false;
  return rest.every((c) => YES.test(c.text) || (c.apart && NOT.test(strip(c.text))));
}

/** The questions a manager's text asks: what a plain yes answers. */
export function questionsIn(text: string): string {
  return sentencesOf(text)
    .filter((s) => s.text.endsWith("?"))
    .map((s) => s.text)
    .join(" ");
}

/** What a yes to `question` gives: what the question names. */
function agreed(question: string): OwnerGrantCover[] {
  const clauses = sentencesOf(questionsIn(question)).flatMap((s) => clausesOf(s.text));
  const out = clauses
    .filter(
      (c) => !LEAVES_OUT.has(c.joined) && !/\b(?:not|leave|keep|without)\b|n't\b/.test(c.text),
    )
    .flatMap((c) => {
      const carries = /\b(?:finish|complete|fix|go ahead|through)\b/.test(c.text);
      return [...named(c.text), ...(carries ? CARRY : [])];
    });
  const work = out.some((c) => c === "merge" || c === "release" || c === "deploy");
  // A release starts with the merge of what is released.
  if (out.includes("release")) out.push("merge");
  return work || out.includes("full_access") ? [...out, "settings", "approvals"] : out;
}

/** Everything the owner's text gives and takes away. `asked`: the question it answers. */
export function readOwner(text: string, asked: string | null = null): OwnerReading {
  const refused = new Set<OwnerGrantCover>();
  const sentences: OwnerReading["sentences"] = [];
  let quoting = false;
  const all = sentencesOf(text);
  all.forEach((sentence, index) => {
    if (sentence.paragraph) quoting = false;
    const read = readSentence(sentence, quoting);
    for (const cover of read.refused) refused.add(cover);
    quoting = quoting || (read.blocked && sentence.text.endsWith(":"));
    const yes = index === 0 && asked !== null && isPlainYes(text);
    sentences.push({
      text: sentence.text,
      covers: [...new Set([...read.covers, ...(yes ? agreed(asked) : [])])],
    });
  });
  return { sentences, refused: [...refused] };
}

function readSentence(sentence: Sentence, quoting: boolean) {
  const covers: OwnerGrantCover[] = [];
  const refused: OwnerGrantCover[] = [];
  const clauses = clausesOf(sentence.text);
  const first = clauses.find((c) => strip(c.text) !== "");
  const question = sentence.text.endsWith("?") || ASKS.test(strip(first?.text ?? ""));
  if (quoting || question) return { covers, refused, blocked: quoting };

  let looking = false;
  let blocked = false;
  let saidNo: "all" | "part" | null = null;
  clauses.forEach((clause, i) => {
    const text = strip(clause.text);
    const next = clauses[i + 1];
    const leavesOut = LEAVES_OUT.has(clause.joined);
    const limit = NOT.exec(text);
    if (limit || leavesOut || (saidNo && goesOn(clause, text, saidNo))) {
      if (limit) saidNo = "all";
      else if (leavesOut) saidNo = "part";
      const about = limit ? text.slice(limit[0].length) : text;
      if (NOT_A_LIMIT.test(about)) {
        saidNo = null;
        if (/^stop\b/.test(about) && next?.joined === "until") covers.push(...CARRY);
        return;
      }
      // "Don't merge until CI is green" is about when; "until I say so" is a no.
      const when = next && ["until", "unless", "before"].includes(next.joined);
      if (when && !/\b(?:i|me|my|we)\b/.test(next.text)) return;
      refused.push(
        ...named(about).filter((c) => c !== "approvals" || /\b(?:approve|answer)/.test(about)),
      );
      return;
    }
    saidNo = null;
    if (blocked) return;
    if (looking && clause.joined === "then") looking = false;
    const given =
      looking && !ON_SOMETHING.test(text) ? [] : instructed(clause.text, clauses.slice(0, i), next);
    if (given.length > 0) {
      covers.push(...given);
      looking = false;
      return;
    }
    if (covers.length > 0 && goesWith(clause)) covers.push(...named(text));
    if (LOOK.test(text)) {
      looking = true;
      // "Tell me how to merge and release it" is about both.
      const then = next?.joined === "then";
      blocked = OPENS_A_QUESTION.test(text) && !(then && !/\b(?:how|why|what)\b/.test(text));
    } else if (REPORTS.test(text) && !/^(?:as )?i (?:said|asked|told)\b/.test(text)) {
      blocked = true;
    }
  });
  return { covers, refused, blocked: blocked || looking };
}

/** Whether a "don't" still holds here: "don't merge or release it", "without merging, releasing". */
function goesOn(clause: Clause, text: string, saidNo: "all" | "part"): boolean {
  if (!["", "and", "or", "nor"].includes(clause.joined)) return false;
  const bare = !text.includes(" ");
  if (saidNo === "part") return bare || /^\w+ing\b/.test(text);
  return bare || (!clause.apart && clause.joined !== "") || clause.joined === "or";
}

/** "…, including the protected files". */
function goesWith(clause: Clause): boolean {
  return (
    clause.joined === "including" ||
    /^(?:even|plus|incl|protected (?:areas?|paths?|files?) (?:included|too))\b/.test(clause.text)
  );
}
