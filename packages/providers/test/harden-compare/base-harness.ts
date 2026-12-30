import type { Case } from "./cases";
import type { Allowance } from "./compare";

/**
 * CodeHarden: what the base branch's own harness still says, when it has one (`./place-base.mjs`
 * extracts its `corpus.json` and `allowances.json`). The comparison runs the pull request's
 * harness, so a pull request that loosens the classifier could also drop the corpus case that would
 * show it, or add an allowance for it. Here every base corpus case is judged whatever the pull
 * request did to it, and every allowance it adds or changes is named for review.
 */

/** What the pull request changed in the harness's committed files, against the base's. */
export interface HarnessChanges {
  /** Base corpus cases the pull request removed or changed: still judged, as the base wrote them. */
  removed: Case[];
  /** Allowances new or changed against the base's: they count, and are shown for review. */
  added: Allowance[];
}

export const NO_CHANGES: HarnessChanges = { removed: [], added: [] };

/** A case as compared: everything that decides how it is judged. */
const caseKey = (c: Case) =>
  JSON.stringify([c.id, c.kind, c.input, c.from ?? "root", sortedLinks(c.links)]);

const sortedLinks = (links: Case["links"]) =>
  Object.entries(links ?? {}).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));

const allowanceKey = (a: Allowance) => JSON.stringify([a.case, a.context, a.input, a.reason]);

/**
 * The head's corpus with every base case it doesn't have as written added back, under the id
 * `base:<id>` (so ids stay unique when the pull request changed a case and kept its id).
 */
export function unionCorpus(
  head: readonly Case[],
  base: readonly Case[],
): { cases: Case[]; removed: Case[] } {
  const kept = new Set(head.map(caseKey));
  const removed = base.filter((c) => !kept.has(caseKey(c)));
  return {
    cases: [...head, ...removed.map((c) => ({ ...c, id: `base:${c.id}` }))],
    removed,
  };
}

/** The head's allowances that the base's file doesn't have exactly as written. */
export function addedAllowances(
  head: readonly Allowance[],
  base: readonly Allowance[],
): Allowance[] {
  const known = new Set(base.map(allowanceKey));
  return head.filter((a) => !known.has(allowanceKey(a)));
}

/** The summary's sections for the harness changes; empty when there are none. */
export function changesSummary(changes: HarnessChanges): string[] {
  const lines: string[] = [];
  if (changes.added.length > 0) {
    lines.push("", "### Allowances added by this pull request: review each", "");
    for (const a of changes.added) {
      lines.push(`- \`${a.case}\` [${a.context}] \`${a.input}\``, `  - Reason: ${a.reason}`);
    }
  }
  if (changes.removed.length > 0) {
    lines.push(
      "",
      "### Corpus cases removed or changed by this pull request",
      "",
      "Still judged as the base branch wrote them, under the id `base:<id>`.",
      "",
    );
    for (const c of changes.removed) lines.push(`- \`${c.id}\` ${c.kind}: \`${c.input}\``);
  }
  return lines;
}
