import { AutonomyMode, isFactoryMode, type OwnerGrantCover } from "@codeden/contracts";
import { at, type Doc } from "./docs";
import { sentencesOf } from "./owner-text";
import { readOwner } from "./word-covers";

/**
 * The factory changes CodeDen shows a card for: a mode that does more by itself, auto-merge, a
 * bigger daily budget and "Require CI" off. A cover is not enough for these: the card goes away
 * only when the owner's own words name the change (`docs/codeharden-owner-grants.md`, "Factory
 * changes that show a card"). When it can't tell, the change isn't named and the card stays.
 */

const VERB =
  /\b(?:turn|switch|start|run|enable|activate|make|set|put|move|change|use|let|allow|take|go|raise|increase|lift)\b/;
/** A part of a product or a report about it, not the thing itself. */
const PART =
  /^['\s-]*(?:s\s+)?(?:bugs?|pages?|buttons?|tests?|code|docs?|cards?|issues?|errors?|panel|fix|labels?|dialog|tab|loop|settings?)\b/;
const NOT =
  /\b(?:not|never|no(?! need)|without(?! me\b| asking\b)|except|unless|until|if|when|once|after|before|off|disable|stop|leave|keep|instead|rather)\b|n't\b/;

const DARK = /\bdark(?: factory| mode)?\b/;
const FACTORY = /\bfactory(?: mode)?\b/;
const ASSISTED = /\bassisted(?: mode)?\b|\bout of manual\b/;
const AUTO_MERGE =
  /\bauto-? ?merg(?:e|ing)\b|\bautomatically merge\b|\bmerge\b[^.]{0,60}\b(?:by itself|by themselves|on its own|automatically|without me)\b/;
const CI = /\brequire ci\b|\bwithout ci\b/;

/** "If a setting needs changing, change it": the owner left the settings to the manager. */
const ANY_SETTING =
  /\b(?:whatever|whichever|any|a) settings?\b.*\bneed|\bfactory settings?\b.*\bneed/;
const ANYTHING =
  /\b(?:change|do|use|adjust|set) (?:anything|everything|whatever)\b.*\bi (?:can|could|may)\b/;

interface Said {
  text: string;
  covers: readonly OwnerGrantCover[] | "agreed";
}

/** The sentences of a kept quote with what each gives; a yes stands with the question it answers. */
function saidIn(quote: string): Said[] {
  const yes = / \(to: \u201c([\s\S]*)\u201d\)$/.exec(quote);
  const own = readOwner(yes ? quote.slice(0, yes.index) : quote).sentences;
  const asked = yes?.[1] ? sentencesOf(yes[1]) : [];
  return [
    ...own.map((s) => ({ text: s.text.toLowerCase(), covers: s.covers })),
    ...asked.map((s) => ({ text: s.text.toLowerCase(), covers: "agreed" as const })),
  ];
}

const gives = (s: Said, cover: OwnerGrantCover) =>
  s.covers === "agreed" || s.covers.includes(cover);

/** Whether a sentence switches on what `what` finds in it. */
function switchesOn(text: string, what: RegExp): boolean {
  const found = what.exec(text);
  if (!found || NOT.test(text)) return false;
  const after = text.slice(found.index + found[0].length);
  return !PART.test(after) && (VERB.test(text.slice(0, found.index)) || /^ on\b/.test(after));
}

/** The dollars a sentence names. */
function dollarsIn(text: string): number[] {
  const found = text.matchAll(
    /\$ ?(\d[\d,]*(?:\.\d+)?)(?![\d,]*k\b)|\b(\d[\d,]*(?:\.\d+)?) ?(?:dollars|usd|bucks)\b/g,
  );
  return [...found].map((m) => Number((m[1] ?? m[2] ?? "").replaceAll(",", "")));
}

const MODES: Record<AutonomyMode, number> = {
  manual: 0,
  assisted: 1,
  software_factory: 2,
  dark_factory: 3,
};

/** Whether a sentence says to do without `what`. */
const saysOff = (s: Said, what: RegExp) =>
  gives(s, "merge") &&
  what.test(s.text) &&
  /\b(?:off|disable|without)\b/.test(s.text) &&
  !/n't\b|\bnot\b|\bnever\b|\bleave\b|\bkeep\b|\bunless\b|\bif\b/.test(s.text);

/**
 * Verification switched off, which the owner's words must name: carrying work through waits for
 * verification, it doesn't take it away.
 */
export function unnamedVerification(change: Doc, now: Doc, quote: string): string[] {
  if (change.mode !== false || now.mode === false) return [];
  const said = saidIn(quote);
  const theirs = said.some(
    (s) =>
      (gives(s, "settings") && ANY_SETTING.test(s.text)) ||
      (s.covers !== "agreed" && gives(s, "budget") && ANYTHING.test(s.text)),
  );
  return theirs || said.some((s) => saysOff(s, /\bverification\b/)) ? [] : ["verification off"];
}

/** What of a factory change shows a card and isn't named in `quote`; empty: none is left. */
export function unnamedIn(change: Doc, now: Doc, quote: string): string[] {
  const said = saidIn(quote);
  if (said.some((s) => s.covers !== "agreed" && gives(s, "budget") && ANYTHING.test(s.text))) {
    return [];
  }
  const settingsAreTheirs = said.some((s) => gives(s, "settings") && ANY_SETTING.test(s.text));
  const out: string[] = [];

  const [to, from] = [AutonomyMode.safeParse(change.mode), AutonomyMode.safeParse(now.mode)];
  if (change.mode !== undefined && change.mode !== null) {
    const goesUp = !to.success || !from.success || MODES[to.data] > MODES[from.data];
    const names =
      to.data === "dark_factory" ? [DARK] : to.data === "assisted" ? [ASSISTED] : [DARK, FACTORY];
    const named = said.some(
      (s) => gives(s, "settings") && names.some((name) => switchesOn(s.text, name)),
    );
    if (goesUp && !named) out.push("the mode");
  }

  const running = from.success && isFactoryMode(from.data);
  const merges = at(change, "limits", "autoMerge") === true;
  if (merges && !(running && at(now, "limits", "autoMerge") === true) && !settingsAreTheirs) {
    if (!said.some((s) => gives(s, "merge") && switchesOn(s.text, AUTO_MERGE))) {
      out.push("auto-merge");
    }
  }

  const was = at(now, "limits", "dailyBudget", "usd");
  const budget = at(change, "limits", "dailyBudget");
  const usd = budget === null ? null : at(budget, "usd");
  if (usd === null ? was !== undefined : typeof usd === "number" && !(Number(was) >= usd)) {
    const sums = said.flatMap((s) =>
      gives(s, "budget") && !/n't\b|\bnot\b|\bnever\b/.test(s.text) ? dollarsIn(s.text) : [],
    );
    const named = usd !== null && sums.some((sum) => sum >= Number(usd));
    if (!named) out.push("a daily budget that high");
  }

  const ciOff =
    at(change, "tuning", "requireCi") === false && at(now, "tuning", "requireCi") !== false;
  if (ciOff && !settingsAreTheirs && !said.some((s) => saysOff(s, CI))) {
    out.push("“Require CI” off");
  }
  return out;
}
