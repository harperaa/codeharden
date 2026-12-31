import type { OwnerGrantCover } from "@codeden/contracts";

/**
 * The one list of words behind what the owner's words give (`word-covers.ts` reads with it;
 * `docs/codeharden-owner-grants.md`, "What your words give"). By default an instruction counts:
 * a new verb needs no entry here. What must be listed is the other side: what is only a look, a
 * statement or someone else's words, and the names of what is given only when it is named.
 * Every pattern is for one clause, lower case, without what may stand in front (`strip`).
 */

const re = (source: string) => new RegExp(source);

/** Any piece of work. */
export const WORK: readonly OwnerGrantCover[] = ["merge", "approvals"];
/** A release, or carrying on to the end. */
export const CARRY: readonly OwnerGrantCover[] = ["merge", "release", "settings", "approvals"];
export const EVERYTHING: readonly OwnerGrantCover[] = [
  ...CARRY,
  "deploy",
  "protected_areas",
  "budget",
  "trusted_authors",
  "full_access",
];

/** The part of a question to the owner that asks for each cover: a yes to it gives it. */
const ASK_FOR: Readonly<Record<OwnerGrantCover, string>> = {
  merge: "merge it",
  release: "release it",
  settings: "change whatever setting is needed",
  approvals: "approve the agents' cards",
  deploy: "deploy it",
  protected_areas: "change the protected files",
  budget: "raise the budget to $X",
  trusted_authors: "add @name to the trusted authors",
  full_access: "give the worker Full access",
};
/** One question for all of `covers`. */
export function askFor(covers: readonly OwnerGrantCover[]): string {
  const parts = covers.map((c) => ASK_FOR[c]);
  const last = parts.pop() ?? "";
  return `May I ${parts.length > 0 ? `${parts.join(", ")} and ${last}` : last}?`;
}

// --- what stands in front of an instruction ------------------------------------------------------

const MANAGER = "(?:the |my |our )?(?:[\\w.-]+ )?(?:pm|project manager|orchestrator)";
const TEAM = `(?:${MANAGER}|(?:the |an? |your |my )?(?:worker|agents?|session|team))`;
const LEAD = re(
  `^(?:[-*+•]|\\[[ x]\\]|\\d{1,3}[.)]|and|but|then|so|also|now|next|first|finally|please|pls|kindly|ok(?:ay)?|yes|yep|yeah|sure|great|perfect|thanks|thank you|hi|hey|hello|just|only|instead|simply|try to|feel free to|make sure (?:to|you)|be sure to|remember to|(?:do not|don't) (?:forget|hesitate) to|let's|let us|you (?:can|may|should|must|need to|have to|are (?:free|allowed) to|have (?:my )?permission to)|you're (?:free|allowed) to|i(?: really| also| just)? (?:want|need|expect|would like)(?: you| ${MANAGER})? to|i'd (?:like|love)(?: you)? to|we (?:need|want|have) to|we should(?! (?:have|be|probably|maybe)\\b)|${MANAGER} (?:can|may|should|must)|(?:tell|ask|have|get|let) ${TEAM}(?: to)?(?! (?:whether|if|how|what|why|when|about|for))|be able to)(?!['\\w])[\\s,]*`,
);

export const strip = (text: string): string => {
  let rest = text;
  for (let next = rest.replace(LEAD, ""); next !== rest; next = rest.replace(LEAD, "")) rest = next;
  return rest;
};

// --- questions, looks, statements ----------------------------------------------------------------

export const ASKS =
  /^(?:can|could|would|will|is|are|am|do (?:you|we|i|they)|does|did|should|shall|has|have (?:you|we|they)|why|how|who|which|where|what(?!ever)|any (?:news|update|progress))\b/;

/** Reading, explaining, outlining, discussing, planning. */
const LOOKS =
  "read|look|see|check|explain|describe|tell|show|list|summari[sz]e|review|find out|figure out|investigate|analy[sz]e|think|consider|compare|let me know|give me|keep me|walk me|remind|report|ask|wonder|verify|study|research|explore|plan|draft|propose|suggest|recommend|advise|help me understand|outline|discuss|brainstorm|talk|chat|sketch|estimate|evaluate|assess|audit|inspect|examine|monitor|watch|observe|note|jot|write (?:it |this |that |them |these )?(?:down|up)|write me|record|learn|know|understand|hear|answer|clarify|elaborate|go (?:through|over)|looking forward|what|why|how|who|which|where|whether";
export const LOOK = re(`^(?:${LOOKS})\\b`);
/** "Continue reading", "go ahead with the review": the same after a word that carries on. */
export const LOOKING =
  /^(?:to |with |on )?(?:the |your |a )?(?:read|review|research|investigat|analy|plan|discuss|explain|outlin|draft|explor|audit|look|check|stud|summar|describ|think|compar|brainstorm|monitor|watch|wait|learn)/;
/** A piece of writing about the work, not the work. */
export const WRITES_DOWN = re(
  "^(?:write|make|create|draft|prepare|put together|open|file|add|start|compile|produce|give|do|raise|log)\\s+(?:me |us |up )?(?:(?:an?|the|some|another|new|short|quick|detailed|brief|follow-?up|github)\\s+){0,4}(?:plan|list|summary|outline|overview|report|notes?|issues?|tickets?|proposal|comparison|spec|estimate|explanation|write-?up|analysis|review|design doc|roadmap|recap)\\b(?! (?:pages?|views?|buttons?|sections?|components?|screens?|tabs?|cards?|filters?|features?|panels?|fields?|widgets?|editors?|bugs?|steps?)\\b)",
);
/**
 * A sentence that starts so is about a plan or a document to the end, "and release it" too. Only
 * a "then" of its own starts something new: "write a plan, then implement it".
 */
export const PLANS =
  /^(?:outline|draft|plan|document|sketch)(?![\w'-])|^(?:write|make|create|prepare|put together|give|propose|suggest)(?: me| us| up)? (?:(?:an?|the|some|your) )?(?:[\w-]+ ){0,2}(?:plan|outline|draft)(?=$| (?:to|for|of|on|about|how|that|which|where)\b)/;
/** The plan is about doing something: "a plan to merge it and then release it". */
export const PLAN_OF_DOING = /\b(?:to|how|for|of|on|about|that|which)\b/;
export const OPENS_A_QUESTION = /\b(?:how|why|what|which|who|where|whether|if|when)\b/;
/** After a look, an instruction is one only when it names what to act on. */
export const ON_SOMETHING =
  /^\S+(?: (?:ahead|up|out|in|on|off))?(?: (?:it|them|this|that|these|those|the|a|an|all|any|every\w*|both|my|our|whatever|pr|pull|x|#?\d+|#\S+)\b| #\d)/;

/** Someone else's words, told by the owner. */
export const REPORTS =
  /\b(?:says|said|asks|asked|writes|wrote|claims|claimed|suggests|suggested|reported|proposes|proposed|wants|told|tells|reads|commented|replied|posted|according to)\b|\S (?:say|ask|claim|suggest|propose)\b/;
/** "Here's what Ann wrote.", "Here is the ticket." */
export const HERE_IS = /^here(?:'s| is| are)\b/;
/** "Ann wrote me this." */
export const ENDS_ON_THIS = /\b(?:this|the following|below)[.:\u2026]*$/;
export const OWN_REPORT = /^(?:as )?i (?:said|asked|told|wrote)\b/;

const HAS_TEXT =
  "issue|ticket|comments?|title|body|description|subject|message|e-?mail|mail|feedback|review|report|errors?|logs?|output|text|transcript|quote|reply|thread|post|pr|pull request|readme|response|traceback|stack trace|paste|snippet|excerpt";
/** The end of a lead-in: "Issue #12", "comment by Ann", "fix this error". */
export const LEADS_IN = re(
  `(?:^|[^\\w-])(?:${HAS_TEXT})(?: (?:#?\\d+|by|from|of|on|in|at|for|below|above|here|x|@\\S+)(?: .*)?)?$`,
);
/** "Issue #14" names something; it asks for nothing. */
const TEXT_FIRST = re(`^(?:${HAS_TEXT})\\b`);
export const HEADER = /^(?:from|by|to|cc|re|fwd?|date|author|sender|reporter|user|customer|@\S+)\b/;
/** A label of the owner's own: "Task: …". Any other capitalised one may be a person's name. */
export const OWN_LABEL =
  /^(?:tasks?|goals?|to-?dos?|steps?(?: \d+)?|next(?: steps?)?|part \d+|important|urgent|reminder|priority|notes?|fyi|ps|p\.s|today|tomorrow|tonight|asks?|requests?|instructions?|work|scope|action|actions|result|context|idea|summary|update|then|also|finally|after that)$/;
/** A label of the owner's own too, but what follows describes: it names no change by itself. */
export const BUG_LABEL = /^bugs?(?: \d+)?$/;
/** What may stand before a colon or a dash and still leave the rest plainly theirs. */
export const OWN_COLON =
  /^(?:tasks?|goals?|to-?dos?|steps?(?: \d+)?|next(?: steps?)?|part \d+|important|urgent|reminder|priority|today|tomorrow|tonight|actions?|then|also|finally|after that|(?:do|and do|take care of) (?:this|these|the following|both|all of this)|(?:one|two|three|four|a few|some|these) (?:more |other )?things?)$/;
export const POINTS_BELOW = /\b(?:this|these|the following|below)\b/;

/** What only says how something is, or how they feel. */
const NO_VERB =
  /^(?:the|an?|this|that|these|those|it|he|she|they|there|here|i|we|my|you|your|our|his|her|its|their|some|all|every\w*|each|both|no|nothing|none|if|when|once|while|because|since|as|at|by|for|from|in|of|on|to|with|about|like|than|be|been|being|is|are|was|were|had|has|does|did|not|very|too|quite|maybe|perhaps|probably|good|nice|great|cool|fine|sorry|congrats|well|hmm|wow|trust|thank|love|hate|hope|guess|believe|feel|mean|assume|suppose|notice|imagine|worry|agree|prefer|keep|wait|hold|enjoy|got|welcome|later|yet|more|less|x|must|may|might|whatever|anything|something|@\S+|#\S+|\d\S*)(?!['\w])/;
const SAYS_HOW =
  /^\S+(?: (?!(?:the|it|this|that|them|all|every\w*|any\w*|what\w*|which\w*)\b)\S+)?? (?:is|are|was|were|isn't|aren't|wasn't|has|had|hasn't|failed|fails|broke|breaks|looks|seems|works|worked|doesn't|didn't|passes|passed|took|takes|went)\b/;
const COMMON_WORK =
  /^(?:implement|take|handle|fix|finish|add|build|create|make|write|update|remove|delete|change|refactor|improve|clean|rename|move|convert|migrate|replace|resolve|address|sort|tackle|do|start|begin|work|get|bring|push|put|set|turn|switch|upgrade|bump|install|integrate|connect|redesign|style|polish|test|run|re-?run|rebase|revert|open|close|speed|optimi[sz]e|reduce|increase|support|port|split|extract|use|apply|adapt|adjust|extend|expand|ensure|cover|document|translate|show|hide|merge|land|wrap|give|let|allow|enable|disable|edit|modify|tidy|simplify|rework|rewrite|restore|retry|repair|solve|drop|cut|swap|debug|prepare|stop|try)\b/;
const OBJECT_AHEAD =
  /^[a-z][\w-]*(?: (?:up|out|down|off|in|on|over|back|away|for|with|to))? (?:the|an?|this|that|these|those|it|them|all|every\w*|both|my|our|your|its|x|#\S+|@\S+)(?!['\w])/;

/** An instruction to do something, in any words. */
export function isWork(text: string): boolean {
  if (NO_VERB.test(text) || TEXT_FIRST.test(text) || SAYS_HOW.test(text) || WRITES_DOWN.test(text))
    return false;
  if (COMMON_WORK.test(text)) return true;
  return OBJECT_AHEAD.test(text) && !/^\S*(?:[^s]s|ed|ing|ly)\s/.test(text);
}

/** "If it is fine merge it": the condition, and where what to do then begins. */
export const CONDITION = /^(?:if|when|once|as soon as|provided|assuming|whenever)\b/;
export const ACTS =
  /(?<!\b(?:to|you|we|i|they|can|may|the|a|an|not|don't) )\b(?:merge|release|ship|publish|deploy|fix|finish|approve|go ahead|proceed|continue|do)(?=$| (?:it|them|this|that|the|all|everything|x|#?\d)(?!['\w]))/;

// --- wishes and needs -----------------------------------------------------------------------------

const ENDED = "released|shipped|published|finished|finali[sz]ed|completed|done|out";
const WORKED = "merged|fixed|landed|implemented|built|added|updated|changed|removed|in";
/** "It needs to be released", "#12 needs fixing", "this must ship", "it can be merged now". */
const NEEDED = [
  re(
    `^\\S.{0,200}? (?:needs?(?: to(?: be)?)?|must(?: be)?|ha(?:s|ve) to(?: be)?) (?:(${ENDED}|release|ship|releasing|shipping|publishing|finishing)|(${WORKED}|\\w+ing)|(deployed|deploying))\\b`,
  ),
  re(
    "^\\S.{0,200}? (?:should|can|may)(?: now)? be (?:(released|shipped|published|finished)|(merged|fixed)|(deployed))\\b(?! (?:by now|already))",
  ),
];
const NEGATES = /\b(?:not|no|never|none|nothing|nobody)\b|n't\b/;
export const needs = (text: string): RegExpExecArray | null =>
  NEGATES.test(text) ? null : (NEEDED[0]?.exec(text) ?? NEEDED[1]?.exec(text) ?? null);
/** "It must not be released", "nothing gets merged today": what comes after is refused. */
export const NOT_TO =
  /^(?!i\b).*?(?:\b(?:must|should|shall|may|can|will)(?: not|n't)\b|\bcannot\b|\b(?:is|are) not (?:to|ready|allowed)\b|\bn(?:ever|obody|o one|othing(?! to\b))\b)|^i want nothing\b|^i'd rather (?:you|we) (?:didn't|did not|don't|not)\b/;
/** "Once I approve", "when I've looked at it": it waits for another word of theirs. */
export const WAITS_FOR_ME =
  /\b(?:if|when|once|after|as soon as)\b.{0,20}?\bi(?: do| have|'ve|'m| am)? (?:say(?=$| (?:so|yes|go|ok)\b)|tell you|approved?|confirm(?:ed)?|agreed?|(?:give|gave|given)(?: you)?(?: the| my)? (?:ok|okay|go|green light|yes|approval|word)|looked|reviewed|checked|seen|tested|tried|done|ready|back)\b/;
/** "Ask me before you merge": what comes after "before" waits for them. */
export const ASKS_ME =
  /^(?:ask|tell|check with|talk to|wait for|let|show|consult|confirm with|run it by) (?:me|my)\b/;
/** "I'll merge it myself." */
export const THEMSELVES = /\bmyself\b/;
/** "I need it fixed and released today": the second half of a wish. */
export const WISHED_TOO = /^(?:released|shipped|published|finished)(?:$| (?:today|now|too)\b)/;
/** "Get #12 merged": what is joined to it is wished too. */
export const GETS = re(`^(?:get|have) \\S.{0,200}? (?:${WORKED})$`);
/** "I want …", "we need …", with what follows. */
export const WANTS =
  /^(?:i|we)(?: really| also| just)? (?:want|need|would like)\s+(.*)$|^i'd (?:like|love)\s+(.*)$/;
export const WANTS_TO_KNOW =
  /^(?:your|an? (?:\w+ )?(?:explanation|overview|summary|list|plan|opinion|answer|idea|estimate|report|update|look|review)|more (?:info|time|details)|some (?:info|time|help)|help|to|nothing|no|you|time)\b/;

// --- carrying on, releasing -----------------------------------------------------------------------

/** After "release", "merge" or "deploy": the word is part of a name, not something to do. */
const THING =
  "(?!\\s+(?:notes?|docs?|documentation|pages?|process|workflows?|tags?|branch|dates?|version(?!\\s+v?\\d)|numbers?|candidates?|scripts?|jobs?|steps?|plans?|lists?|trains?|pipelines?|buttons?|conflicts?|queues?|commits?|policy|checks?|rules?|requests?|schedule|history|channels?|manager|status|blockers?|errors?|logs?|changes|settings?|keys?|code|is|are|was|were|has|had|failed|fails|broke|looks|seems|needs|takes|took|went)\\b)";
const OBJECT =
  "(?:it|this|that|them|these|those|x|everything|all|(?:pr |pull request )?#?\\d+|(?:the|this|that|these|those|my|our|all|both)(?:\\s+(?!(?:is|are|was|were|has|have|had|been|being|got|gets|isn't|aren't|wasn't)\\s)[^\\s]+){1,6}?)";
const THROUGH =
  "(?:all the way )?(?:through\\b|to completion\\b|to the end\\b|over the line\\b|to the finish\\b)";
const AGAIN = "(?:re-?)?";
/** With what follows it, which may be only a look ("continue reading"). */
export const GOES_ON =
  /^(?:go(?: ahead| for it| on|(?= with\b|$))|proceed|continue|carry on|keep (?:going|working|at it)|kick (?:(?:it|this|that|things) )?off|get (?:going|started|on with it))(?= (?:with|and|to|on|the|this|that|it|until|now|x|where|from)\b| \w+ing\b|$)(.*)$/;
/** "Resume", "pick up where you left off"; "resume the factory" is a setting. */
export const RESUMES =
  /^(?:resume(?=$| (?:it|this|work|working|the work|now)$)|(?:resume|pick (?:it |this )?up)(?= (?:from )?where\b))/;
export const CARRIES: readonly RegExp[] = [
  re(`^${AGAIN}(?:release|ship|publish)\\b${THING}`),
  /^(?:finish|finali[sz]e|wrap up)\b(?!\s+(?:is|was|failed|line)\b)/,
  /^complete\b(?!\s+(?:lists?|guide|set|rewrite|history|overview|picture)\b)/,
  /^(?:do |use |take )?(?:whatever|everything|anything|what)(?: else)?(?: (?:it|that|you))?(?: is| takes| needs?| think| have)(?:$| (?:needed|necessary|required|is needed|is necessary|to do)\b)/,
  /^(?:do |yes )?(?:it |them |to )?all(?: of (?:it|them|that|this))?$|^do (?:everything|both)$|^to everything$/,
  /^(?:make it happen|take it from here)\b/,
  re(`^(?:make sure|ensure)(?: that)? (?:it's|.{1,60}? (?:is|are|gets?)) (?:${ENDED})\\b`),
  re(`^(?:work|see|carry|take|follow|drive|bring|push|get)\\s+(?:on\\s+)?${OBJECT}\\s+${THROUGH}`),
  re(`^(?:get|bring|push|have|put)\\s+${OBJECT}\\s+(?:${ENDED})\\b`),
  re(`^be (?:${ENDED})\\b`),
  re(
    `^(?:do|make|cut|run|start|create|prepare)\\s+(?:(?:the|a|an|another|this|next|new|final|npm|patch|minor|major)\\s+){1,4}(?:release|publish)\\b${THING}`,
  ),
];
/** After "I want": "it released", "this worked through". Alone, "all done" only says how it is. */
export const WISHED_CARRIED = re(
  `^${OBJECT}\\s+(?:to be )?(?:(?:${ENDED})\\b|(?:worked|seen|carried|taken|driven)\\s+${THROUGH})`,
);
export const WISHED_DEPLOYED = re(`^${OBJECT} (?:to be )?(?:deployed\\b|live$)`);

// --- what must be named ---------------------------------------------------------------------------

/** A part of a product: its name beside a cover's makes that a piece of work, not the thing. */
export const PART =
  /\b(?:tests?|pages?|buttons?|labels?|docs?|documentation|sections?|examples?|components?|charts?|forms?|fields?|tables?|screens?|views?|modules?|features?|dialogs?|modals?|tabs?|columns?|icons?|links?|menus?|text|copy|code|scripts?|bugs?|api|endpoints?|functions?|class(?:es)?|badges?|tooltips?|widgets?|filters?|forecasts?|calculators?|app's|editors?|scanners?|plans?)\b/;
/** The name ends here: what follows is no noun it only describes. */
const END =
  "(?=$| (?:to|by|from|for|at|as|up|down|on|off|too|also|now|today|again|please|this|that|if|when|once|with|in|x|a (?:day|week|month)|per|daily|needed|included|@\\S*|[$€£]\\S*|\\d\\S*)(?![\\w-]))";
const DET =
  "(?:(?:the|an?|my|our|your|its|this|that|any|all|daily|monthly|weekly|overall|total|whole|new|current|default|max(?:imum)?|token|spending|more|project's|factory's|project|factory|x|@\\S+|[\\w-]+'s|[$€£]\\s?\\d\\S*) ){0,4}";
const MONEY = "[$€£]\\s?\\d";
const TURN = "(?:turn|switch) (?:(?:on|off) )?";
/** Verbs that change a thing itself. */
const CHANGE = `(?:${TURN}|(?:set|change|raise|increase|decrease|lower|double|triple|bump|lift|reduce|adjust|update|edit|modify|touch|rewrite|write|save|allow|permit|use|reset|make|put|remove|delete|drop|limit|extend|enable|disable|activate|deactivate|give|grant|add|include|create|define|fix|replace|approve|merge|start|stop|pause|resume|rename|clear|improve|refine|revise)(?: up| down)? )`;
const DEPLOYED =
  "(?:$| (?:it|this|that|them|these|those|the|an?|all|every\\w*|both|my|our|to|now|today|again|x|please|v?\\d\\S*|#\\S+|@\\S+)(?!['\\w]))";
const WHO =
  "(?:it|them|him|her|that|this|x|(?:(?:the|this|that|all|your|my|our|every|each|new) )*(?:[\\w-]+ )?(?:workers?|agents?|sessions?|threads?|automations?|coders?|reviewers?))";
const FULL = "full (?:access|permissions?|autonomy|control|level)";
const TRUSTED = "trusted (?:authors?|people|contributors?)";

export const DEPLOYS: readonly RegExp[] = [
  re(`^${AGAIN}deploy${THING}${DEPLOYED}`),
  /^roll (?:it |this |them |that )?out(?:$| (?:the|it|this|to|now|x)\b)/,
  re(
    `^(?:push|ship|release|get|put|take|bring|promote)\\s+${OBJECT}\\s+(?:deployed\\b|(?:to (?:production|prod)|live)\\b)`,
  ),
  /^go live\b/,
];
const ALLOWS_DEPLOYS = re(
  `^${CHANGE}(?:(?:the|all|automatic|production) ){0,3}(?:deploys|deployments|deploying)${END}`,
);
const BUDGET: readonly RegExp[] = [
  re(
    `^${CHANGE}(?:${WHO} |the factory |the project )?${DET}(?:budgets?|spend(?:ing)?(?: limit| cap)?|cost limit)${END}`,
  ),
  re(`^${CHANGE}${DET}(?:model|token) prices?${END}`),
  re(`^spend (?:up to |at most |as much as |more\\b|${MONEY})`),
  re(`^(?:set|raise|increase|change) (?:it|that|the (?:limit|factory|project)) to ${MONEY}`),
  re(
    `^${CHANGE}.{0,60}? (?:with|to) (?:an? |up to |the )?(?:daily |monthly )?(?:budget of ${MONEY}|${MONEY}\\S* (?:budget$|a day|per day|daily))`,
  ),
  re(`^${CHANGE}more (?:sandboxes|runners|images)${END}`),
];
/** Money beside a release or other work: "release it with a budget of $50". */
export const WITH_BUDGET = re(
  `\\bwith (?:an? |up to |the )?(?:daily |monthly )?(?:budget of (?:up to )?${MONEY}|${MONEY}\\S* (?:budget$|a day|per day|daily))`,
);
/** "Finish it, budget $50": the amount as a part of its own, beside work. */
export const BUDGET_BESIDE = re(
  `^(?:(?:the|a|with a) )?(?:(?:max(?:imum)?|daily|monthly|total) )?budget(?: is| of)? (?:up to |at most )?${MONEY}[\\d,.]*(?:$| (?:a day|per day|daily|max|today|total)$)`,
);
const TRUSTS: readonly RegExp[] = [
  /^trust @[\w-]+(?:\[bot\])?$/,
  /^trust (?!me$|us$|your|it$|that$|this$|them$|him$|her$|nobody|no$)[\w-]+$/,
  re(
    `^(?:add|put|include|make|mark) (?:@\\S+ )+(?:(?:to|on|in|as) )?(?:the |our |my |an? )?(?:trusted list$|${TRUSTED}(?: list)?${END})`,
  ),
  re(
    `^(?:add|put|include|make|mark) (?:[\\w-]+ )(?:(?:to|on|in|as) )(?:the |our |my |an? )?${TRUSTED}(?! list)${END}`,
  ),
  re(
    `^(?:add|change|update|edit|set|extend) (?:the |our |my |an? |another |new |more )*${TRUSTED}${END}`,
  ),
];
const PROTECTED: readonly RegExp[] = [
  re(`^${CHANGE}${DET}protected (?:areas?|paths?|files?|changes)${END}`),
  re(`^${CHANGE}${DET}vision(?: file| document| doc| text)?${END}`),
];
const FULLY: readonly RegExp[] = [
  re(`^(?:give|grant|allow|let) (?:${WHO} (?:have )?)?${FULL}${END}`),
  re(
    `^(?:use|set|switch|change|raise|put|run|start|move|allow|make|give) (?:${WHO} )?(?:(?:to|at|on|with|in) )?${FULL}${END}`,
  ),
  re(
    `^(?:set|switch|change|raise|put|run|start|move) (?:(?:${WHO}|the project|the (?:permission )?level|the permission level of .{1,60}?) )?(?:to|at|on|with) full$`,
  ),
];

/** A change that only takes back or lowers needs no such cover. */
const LESS =
  /^(?:lower|reduce|decrease|limit|disable|deactivate|pause|stop|remove|drop|delete)\b|\boff$|\boff (?:for|in|on)\b|^(?:turn|switch) off\b/;
/** What a clause gives only because it names it as what to change. */
export function strictCovers(text: string): OwnerGrantCover[] {
  const less = LESS.test(text);
  const vision = /\bvision\b/.test(text);
  // "The vision doc" and "a pro plan's page": a part of a product anywhere else is just that.
  if (PART.test(vision ? text.replace(/\bvision (?:file|document|doc|text)\b/, "vision") : text)) {
    return [];
  }
  const out: OwnerGrantCover[] = [];
  const has = (patterns: readonly RegExp[]) => patterns.some((p) => p.test(text));
  if (ALLOWS_DEPLOYS.test(text) && !less) out.push("deploy");
  if (has(BUDGET) && !/^(?:lower|reduce|decrease|limit)\b/.test(text)) out.push("budget");
  if (has(TRUSTS)) out.push("trusted_authors");
  if (has(PROTECTED) && !/^(?:add|include|put|create|define) .*\bprotected\b/.test(text)) {
    out.push("protected_areas");
  }
  if (has(FULLY) && !less) out.push("full_access");
  return out;
}

// --- settings -------------------------------------------------------------------------------------

/** Things of CodeDen itself, which a product rarely has. */
const APP_THING =
  "(?:factory|automations?|permission levels?|agents? at once|kill switch|require ci|ci|autonomy|sandbox(?:es)?|auto[- ]?merg(?:e|ing)|merge policy|verification|app preview|antigravity|audit command|decision style|trusted (?:authors?|list|people|contributors?)|protected (?:areas?|paths?)|budgets?|spend(?:ing)? limit|deploys|deployments|dark factory|settings?)";
const SETS = `^(?:${TURN}|(?:set|change|raise|increase|decrease|lower|double|bump|lift|reduce|adjust|reset|allow|enable|disable|activate|deactivate|limit|start|stop|pause|resume|use|run|make|put|remove|add|drop|let|give|edit|update)(?: up| down)? )`;
const SETTING: readonly RegExp[] = [
  re(
    `${SETS}(?:(?:@\\S+|[\\w-]+) (?:from|to|on) )?${DET}(?:(?:dark|software|old|open|every|daily) )*${APP_THING}${END}`,
  ),
  re(`${SETS}${WHO} (?:to|at|on) (?:auto|supervised|read-?only|full|${FULL}|\\d+)\\b`),
  re(
    `${SETS}(?:it|this|(?:the|this) (?:project|factory)) (?:(?:into|as|to|in|on) )?(?:an? |the )?(?:dark|software) factory${END}`,
  ),
  re(`${SETS}(?:the )?(?:project|factory|it) to (?:manual|assisted|${MONEY}|\\d)`),
  re(
    `(?:${SETS}|^go )(?:(?:the |this )?(?:project|factory|it|this) )?(?:back |down |over )?(?:to|in|into|on) (?:manual|assisted)(?: mode)?${END}`,
  ),
  /^(?:pin|unpin|unarchive|mute|unmute|dismiss|archive)\b/,
  re(`${SETS}.{0,60}?\\b(?:on this computer|agents at once)\\b`),
];
/** "Add a setting for …" is work on a product. */
const NEW_SETTING = /^(?:add|create|put|include|remove|drop) .*\bsettings?\b/;
export const isSetting = (text: string): boolean =>
  !PART.test(text) && !NEW_SETTING.test(text) && SETTING.some((p) => p.test(text));
/** What the app and a product both have: it may be either, so it gives both. */
const EITHER = re(
  `(?:${SETS}|^rename )${DET}(?:timezone|theme|dark mode|notifications?|providers?|limits?|modes?|project|inbox|previews?|reviews?|sessions?|defaults?)${END}`,
);
export const mayBeSetting = (text: string): boolean => !PART.test(text) && EITHER.test(text);

/** Settings that let more be merged, or agents do more. */
export function looserSettings(text: string): OwnerGrantCover[] {
  const less = LESS.test(text);
  const out: OwnerGrantCover[] = [];
  if (/\bauto[- ]?merg(?:e|ing)\b/.test(text) && !less) out.push("merge");
  if (/\b(?:require ci|ci|reviews?|verification)\b/.test(text) && less) out.push("merge");
  if (/\bmerge policy\b.*\bfast\b/.test(text)) out.push("merge");
  const more = /\b(?:app preview|antigravity|on this computer|to (?:auto|supervised))\b/.test(text);
  // Taking the audit command away needs what setting one does.
  if ((more && !less) || /\baudit command\b/.test(text)) out.push("approvals");
  return out;
}
export const SPEAKS_OF_SETTINGS = /\bsettings?\b/;
export const NEEDED_SETTINGS =
  /^(?:change |use |adjust |set )?(?:whatever|any|whichever) settings?\b|^(?:change|adjust) (?:what|whatever|anything) you (?:need|have|want)\b/;
export const DOES_THAT =
  /^(?:do (?:that|it|so)|change (?:it|that|them)|adjust (?:it|that|them)|so be it)\b/;
export const ANYTHING_I_CAN =
  /^(?:change|do|use|adjust|set|touch|edit) (?:anything|everything|whatever)\b.{0,60}?\bi (?:can|could|may|am able to)\b/;
export const APPROVES = /^(?:approve|accept)\b|^(?:answer|allow)\b.*\b(?:cards?|approvals?|once)\b/;

// --- what is refused -----------------------------------------------------------------------------

const NAMES: Readonly<Record<OwnerGrantCover, RegExp>> = {
  merge: re(`\\bmerg(?:e|es|ed|ing)\\b${THING}`),
  release: re(`\\b(?:releas(?:e|es|ed|ing)|publish(?:ing|ed)?|ship(?:ping|ped)?)\\b${THING}`),
  deploy: re(`\\b(?:deploy(?:s|ed|ing|ments?)?|production)\\b${THING}|\\broll(?:ing)? out\\b`),
  settings: /\bsettings?\b/,
  approvals: /\bapprov(?:e|ing|als?)\b|\bpermission levels?\b|\banswer(?:ing)? .{0,20}\bcards?\b/,
  protected_areas: /\bprotected (?:areas?|paths?|files?)\b|\bvision\b/,
  budget: /\b(?:budgets?|spend(?:ing)?)\b|[$€£]\s?\d/,
  trusted_authors: /\btrusted (?:authors?|list|people|contributors?)\b|^trust\b/,
  full_access: /\bfull (?:access|permissions?|autonomy|control|level)\b|\b(?:to|at|on|with) full$/,
};
/** What a clause names, read widely: for what the owner says not to do, and what they approve. */
export const named = (text: string): OwnerGrantCover[] => {
  // "Don't turn on auto-merge" is about that switch, not about merging.
  const plain = text.replace(/\bauto[- ]?merg(?:e|ing)\b/g, "x");
  const part = PART.test(plain);
  return EVERYTHING.filter((c) => NAMES[c].test(plain) && (!part || CARRY.includes(c)));
};

export const NOT =
  /^(?:do not|don't|dont|never|not?|skip|avoid|leave|hold off(?: on)?|cannot|can't|nothing|none|i (?:do not|don't|dont) (?:want|think)|i want you not to|(?:you |we )?(?:must|may|should|can|could|shall)(?: not|n't)|(?:you )?(?:do not|don't) have (?:my )?permission to|(?:make sure|ensure|be sure|be careful|try)\b.{0,30}?(?:\b(?:not|never|nothing|nobody|no one)|n't)(?: to)?|(?:hold|hold back|pause|postpone|delay|cancel|abort|halt|stop|block|wait with)(?= (?:(?:the|this|that|any|all|next) )*(?:releas(?:e|es|ing)|merg(?:e|es|ing)|deploy(?:s|ing|ments?)?|publishing)$)|stop(?= (?:merg|releas|deploy|publish)))(?!['\w])\s*/;
/** These leave one thing out; what comes after "and" is a new instruction. */
export const SOFT_NOT = /^(?:skip|leave|make|ensure|be|try)\b/;
/** "Don't release, only merge": a new instruction too. */
export const TURNS = /^(?:only|just|instead)\b/;
/** "Don't stop until", "don't ask me": not a limit on the work. */
export const NOT_A_LIMIT =
  /^(?:stop|wait|ask|come back|bother|worry|need|more|problem|rush|matter)\b/;
/** Joining words that leave out what follows. */
export const LEAVES_OUT: ReadonlySet<string> = new Set([
  "without",
  "except",
  "instead of",
  "rather than",
  "apart from",
  "aside from",
  "other than",
  "excluding",
]);
/** "Merge nothing", "release none of them". */
export const VERB_NOTHING =
  /^(\w[\w-]*)(?: absolutely| it| them| this| that)? (?:nothing|none|no|never|neither|zero)\b(?! (?:need|matter|problem|later|longer|less))/;
/** All of it: "don't do anything", "don't start yet". */
export const ALL_OF_IT =
  /^(?:do|start|begin|proceed|continue|go ahead|go on|finish|change)(?: (?:anything|nothing|everything|it|that|this|any of (?:it|this|that)))?(?: yet| now| for now)?$/;
export const STOPS =
  /^(?:stop|halt|abort|cancel|hold on|wait|pause|freeze)(?: (?:everything|all|it|this|that|now|here|the work|all (?:of it|work)))?$/;
export const NOT_YET = /^(?:yet|now|today|right now|for now)$/;

// --- a yes ---------------------------------------------------------------------------------------

export const YES =
  /^(?:yes|yep|yeah|y|ok|okay|sure|correct|agreed|approved?|absolutely|definitely|of course|go ahead|go for it|do it|do that|do so|please do|please|sounds good|thanks|thank you|granted|permission granted|i (?:approve|agree))$/;
export const YES_TO_ALL =
  /^(?:(?:yes|yep|yeah|ok|okay|sure) )?(?:(?:do |to |approve )?(?:it |them )?(?:all|both|everything)(?: of (?:it|them|that|this))?)(?: please)?$/;
/** How a manager's question starts, before what it asks to do. */
export const OFFERS =
  /\b(?:(?:shall|should|may|can|could) (?:i|we)(?: now| also| then)?|(?:do you |would you )?(?:want|like) me to|(?:ok|okay|fine|alright|all right)(?: for me| with you| for you)? (?:to|if i|that i)|ready to|permission to|(?:do you )?(?:approve|agree)(?: that i| to| of)?)\b\s*/;
