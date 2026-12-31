import type { AutonomyMode, OwnerGrantCover, OwnerNamed } from "@codeden/contracts";
import { type Clause, clausesOf } from "./owner-text";
import { strip } from "./word-list";

/**
 * What one sentence of the owner's names itself: a factory mode, auto-merge, an amount, "Require
 * CI" or verification off, a pull request, an author. `word-covers.ts` asks once per sentence
 * while it reads the message, and the answer is kept with the turn and the grant
 * (`OwnerNamed`). Nothing here is ever asked about a kept quote.
 */

const VERB =
  /\b(?:turn|switch|start|run|enable|activate|make|set|put|move|change|use|let|allow|take|go|raise|increase|lift)\b/;
/** A part of a product or a report about it, not the thing itself. */
const PART =
  /^['\s-]*(?:s\s+)?(?:bugs?|pages?|buttons?|tests?|code|docs?|cards?|issues?|errors?|panel|fix|labels?|dialog|tab|loop|settings?)\b/;
const NOT =
  /\b(?:not|never|no(?! need)|without(?! me\b| asking\b)|except|unless|until|if|when|once|after|before|off|disable|stop|leave|keep|instead|rather)\b|n't\b/;
const NEGATED = /n't\b|\bnot\b|\bnever\b|\bkeep\b|\bunless\b|\bif\b/;

const DARK = /\bdark factory(?: mode)?\b/;
const FACTORY = /\bfactory(?: mode)?\b/;
const ASSISTED = /\bassisted(?: mode)?\b|\bout of manual\b/;
const MANUAL = /(?<!\bout of )\bmanual(?: mode)?\b/;
const FACTORY_OFF =
  /\b(?:(?:turn|switch) off|disable|exit) (?:the |this |our |my )?(?:(?:dark|software) )?factory(?: mode)?\b|\b(?:turn|switch) (?:the |this |our |my )?(?:(?:dark|software) )?factory(?: mode)? off\b/;
const AUTO_MERGE =
  /\bauto-? ?merg(?:e|ing)\b|\bautomatically merge\b|\bmerge\b[^.]{0,60}\b(?:by itself|by themselves|on its own|automatically|without me)\b/;

const ITS = "(?:(?:the|this|our|my|its|project's) ){0,2}";
const ENDS = "(?=$| (?:for|in|on|here|now|today|too|also|again|please|this|while|to)\\b)";
/** An instruction to switch it off, or "without" it: not a word about it in some other work. */
const off = (what: string) => ({
  said: new RegExp(
    `^(?:(?:turn|switch) off|disable) ${ITS}${what}(?: mode)?${ENDS}|^(?:(?:turn|switch) )?${ITS}${what}(?: mode)?(?: (?:for|in|on) .{1,40}?)? off\\b`,
  ),
  without: new RegExp(`^(?:wait(?:ing)? for )?${ITS}${what}(?: mode)?$`),
});
const CI_OFF = off("(?:require )?ci");
const VERIFICATION_OFF = off("verification");
const AUDIT_COMMAND = new RegExp(
  `^(?:(?:turn|switch)(?: off)?|disable|change|set|update|edit|replace|remove|delete|drop|clear) ${ITS}audit command${ENDS}`,
);
/** "May I …", "I want …" in front of it. */
const FRONT = /^(?:(?:may|shall|should|can|could) (?:i|we)|(?:i|we) (?:want|need)) /;

/** "If a setting needs changing, change it": the owner left the settings to the manager. */
const ANY_SETTING =
  /\b(?:whatever|whichever|any|a) settings?\b.*\bneed|\bfactory settings?\b.*\bneed/;
const ANYTHING =
  /\b(?:change|do|use|adjust|set) (?:anything|everything|whatever)\b.*\bi (?:can|could|may)\b/;

/** Whether a sentence switches on what `what` finds in it. */
function switchesOn(text: string, what: RegExp): boolean {
  const found = what.exec(text);
  if (!found || NOT.test(text)) return false;
  const after = text.slice(found.index + found[0].length);
  return !PART.test(after) && (VERB.test(text.slice(0, found.index)) || /^ on\b/.test(after));
}

const instruction = (clause: Clause) => strip(clause.text.replace(FRONT, ""));

/** Whether a sentence says to do without something. */
const saysOff = (text: string, { said, without }: ReturnType<typeof off>) =>
  !NEGATED.test(text) &&
  !/\bleave\b/.test(text) &&
  clausesOf(text).some((c) =>
    c.joined === "without" ? without.test(c.text) : said.test(instruction(c)),
  );

function turnsFactoryOff(text: string): boolean {
  const found = FACTORY_OFF.exec(text);
  return !!found && !NEGATED.test(text) && !PART.test(text.slice(found.index + found[0].length));
}

/** The dollars a sentence names. */
function dollarsIn(text: string): number[] {
  const found = text.matchAll(
    /\$ ?(\d[\d,]*(?:\.\d+)?)(?![\d,]*k\b)|\b(\d[\d,]*(?:\.\d+)?) ?(?:dollars|usd|bucks)\b/g,
  );
  return [...found]
    .map((m) => Number((m[1] ?? m[2] ?? "").replaceAll(",", "")))
    .filter(Number.isFinite);
}

/**
 * The factory changes a sentence names (`named-changes.ts`), as far as it gives the cover each
 * takes. `covers: "agreed"`: it is the manager's question the owner said a plain yes to.
 */
export function factoryNamed(
  text: string,
  covers: readonly OwnerGrantCover[] | "agreed",
): OwnerNamed {
  const gives = (cover: OwnerGrantCover) => covers === "agreed" || covers.includes(cover);
  const out: OwnerNamed = {};
  if (gives("settings")) {
    const modes: AutonomyMode[] = [];
    if (switchesOn(text, MANUAL)) modes.push("manual");
    if (switchesOn(text, ASSISTED)) modes.push("assisted");
    if (switchesOn(text, FACTORY)) modes.push("software_factory");
    if (switchesOn(text, DARK)) modes.push("dark_factory");
    if (modes.length > 0) out.modes = modes;
    if (turnsFactoryOff(text)) out.factoryOff = true;
    if (ANY_SETTING.test(text)) out.anySetting = true;
    if (!NEGATED.test(text) && clausesOf(text).some((c) => AUDIT_COMMAND.test(instruction(c)))) {
      out.auditCommand = true;
    }
  }
  if (gives("merge")) {
    if (switchesOn(text, AUTO_MERGE)) out.autoMerge = true;
    if (saysOff(text, CI_OFF)) out.ciOff = true;
    if (saysOff(text, VERIFICATION_OFF)) out.verificationOff = true;
  }
  if (gives("budget")) {
    // A question is never "anything I can": its yes gives only what it names.
    if (covers !== "agreed" && ANYTHING.test(text)) out.anything = true;
    const sums = /n't\b|\bnot\b|\bnever\b/.test(text) ? [] : dollarsIn(text);
    if (sums.length > 0) out.dailyBudgetUsd = Math.max(...sums);
  }
  return out;
}

/** The most pull requests and authors kept as named. */
const MAX_NAMES = 100;

/** "not #12", "all except #12 and #13": what follows in the sentence isn't named. */
const LEFT_OUT =
  /(?:\b(?:not|never|except|without|skip|leave|but no|other than|apart from|instead of|excluding)\b|n't\b)/;

/**
 * The pull requests and authors a sentence names, and doesn't leave out. A number alone may be
 * anything, and so may a word that is also someone's login: it needs its @.
 */
export function pullsNamed(text: string): OwnerNamed {
  const left = LEFT_OUT.exec(text)?.index ?? text.length;
  const own = text.slice(0, left);
  const numbered = own.matchAll(/(?:#|\/pull\/|\b(?:pr|merge|pull request) )(\d+)\b/g);
  const at = own.matchAll(/(?<![\w@/.-])@([a-z0-9][a-z0-9-]*(?:\[bot\])?)/g);
  const pullRequests = [...numbered].map((m) => Number(m[1])).filter(Number.isSafeInteger);
  const authors = [...at].map((m) => m[1] ?? "").filter((a) => a !== "" && a.length <= 100);
  return {
    ...(pullRequests.length > 0 ? { pullRequests: pullRequests.slice(0, MAX_NAMES) } : {}),
    ...(authors.length > 0 ? { authors: authors.slice(0, MAX_NAMES) } : {}),
  };
}

const joined = <T>(a: readonly T[] | undefined, b: readonly T[] | undefined): T[] | undefined =>
  a || b ? [...new Set([...(a ?? []), ...(b ?? [])])].slice(0, MAX_NAMES) : undefined;

/** Everything several sentences name together. */
export function allNamed(parts: readonly OwnerNamed[]): OwnerNamed {
  const out: OwnerNamed = {};
  for (const p of parts) {
    for (const key of [
      "anything",
      "anySetting",
      "factoryOff",
      "autoMerge",
      "ciOff",
      "verificationOff",
      "auditCommand",
    ] as const) {
      if (p[key]) out[key] = true;
    }
    const usd = [out.dailyBudgetUsd, p.dailyBudgetUsd].filter((n) => n !== undefined);
    if (usd.length > 0) out.dailyBudgetUsd = Math.max(...usd);
    const modes = joined(out.modes, p.modes);
    if (modes) out.modes = modes;
    const pullRequests = joined(out.pullRequests, p.pullRequests);
    if (pullRequests) out.pullRequests = pullRequests;
    const authors = joined(out.authors, p.authors);
    if (authors) out.authors = authors;
    const leftOut = joined(out.leftOut, p.leftOut);
    if (leftOut) out.leftOut = leftOut;
  }
  return out;
}
