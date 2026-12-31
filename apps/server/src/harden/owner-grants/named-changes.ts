import { AutonomyMode, isFactoryMode, type OwnerNamed } from "@codeden/contracts";
import { at, type Doc } from "./docs";

/**
 * The factory changes CodeDen shows a card for: a mode that does more by itself, auto-merge, a
 * bigger daily budget and "Require CI" off. A cover is not enough for these: the card goes away
 * only when the owner's own words name the change (`docs/codeharden-owner-grants.md`, "Factory
 * changes that show a card"). What they name was read with their message (`named-words.ts`) and
 * is compared here. When it can't tell, the change isn't named and the card stays.
 */

const MODES: Record<AutonomyMode, number> = {
  manual: 0,
  assisted: 1,
  software_factory: 2,
  dark_factory: 3,
};

/**
 * Verification switched off, which the owner's words must name: carrying work through waits for
 * verification, it doesn't take it away.
 */
export function unnamedVerification(change: Doc, now: Doc, named: OwnerNamed): string[] {
  if (change.mode !== false || now.mode === false) return [];
  return named.anything || named.anySetting || named.verificationOff ? [] : ["verification off"];
}

/**
 * Whether a change of mode ends verification without words for it. Verification only applies in
 * a factory mode, so leaving one while it is on (`now.verification`) switches it off too.
 */
export function endsVerification(change: Doc, now: Doc, named: OwnerNamed): boolean {
  const [to, from] = [AutonomyMode.safeParse(change.mode), AutonomyMode.safeParse(now.mode)];
  if (now.verification !== true || !to.success || isFactoryMode(to.data)) return false;
  if (from.success && !isFactoryMode(from.data)) return false;
  const theirs = named.anything || named.verificationOff || named.factoryOff;
  return !theirs && !named.modes?.includes(to.data);
}

/** What of a factory change shows a card and isn't in what the owner named; empty: none is left. */
export function unnamedIn(change: Doc, now: Doc, named: OwnerNamed): string[] {
  if (named.anything) return [];
  const out: string[] = [];

  const [to, from] = [AutonomyMode.safeParse(change.mode), AutonomyMode.safeParse(now.mode)];
  if (change.mode !== undefined && change.mode !== null) {
    const goesUp = !to.success || !from.success || MODES[to.data] > MODES[from.data];
    if (goesUp && !(to.success && named.modes?.includes(to.data))) out.push("the mode");
  }
  if (endsVerification(change, now, named)) out.push("the mode, which also ends verification");

  const running = from.success && isFactoryMode(from.data);
  const merges = at(change, "limits", "autoMerge") === true;
  if (merges && !(running && at(now, "limits", "autoMerge") === true)) {
    if (!named.anySetting && !named.autoMerge) out.push("auto-merge");
  }

  const was = at(now, "limits", "dailyBudget", "usd");
  const budget = at(change, "limits", "dailyBudget");
  const usd = budget === null ? null : at(budget, "usd");
  if (usd === null ? was !== undefined : typeof usd === "number" && !(Number(was) >= usd)) {
    const most = named.dailyBudgetUsd;
    if (usd === null || most === undefined || !(most >= Number(usd))) {
      out.push("a daily budget that high");
    }
  }

  const ciOff =
    at(change, "tuning", "requireCi") === false && at(now, "tuning", "requireCi") !== false;
  if (ciOff && !named.anySetting && !named.ciOff) out.push("“Require CI” off");
  return out;
}
