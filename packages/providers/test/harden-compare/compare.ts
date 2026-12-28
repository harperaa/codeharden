import { changesSummary, type HarnessChanges, NO_CHANGES } from "./base-harness";
import { type Case, describeVerdict, severityOf, type Verdict } from "./cases";
import { type CompareContext, fill } from "./contexts";

/**
 * CodeHarden: the comparison itself. Every case is judged in every context by the classifier of
 * the base branch and by the head's; a case whose verdict is less severe on the head (or asks on
 * the base and not on the head) is looser. Looser cases fail, unless an allowance names that exact
 * case; stricter ones are only counted. An allowance that matches no looser case is stale and
 * fails too, so the allowance file only ever lists loosenings that really happen.
 */

/** Judges one case in one context. */
export type Judge = (kase: Case, context: CompareContext) => Verdict;

/** An intended loosening (`./allowances.json`): the exact case, context and input, and why. */
export interface Allowance {
  case: string;
  context: string;
  /** The input as judged, placeholders filled in. */
  input: string;
  reason: string;
}

export interface Difference {
  case: string;
  family: string;
  context: string;
  kind: Case["kind"];
  input: string;
  base: Verdict;
  head: Verdict;
}

export interface Comparison {
  judged: number;
  looser: Difference[];
  /** Looser cases an allowance names, with its reason. */
  allowed: (Difference & { reason: string })[];
  stricter: Difference[];
  stale: Allowance[];
}

/** Compares `base` and `head` over every case in every context. */
export function compareClassifiers(
  base: Judge,
  head: Judge,
  cases: readonly Case[],
  contexts: readonly CompareContext[],
  allowances: readonly Allowance[] = [],
): Comparison {
  const result: Comparison = { judged: 0, looser: [], allowed: [], stricter: [], stale: [] };
  const used = new Set<Allowance>();
  for (const kase of cases) {
    for (const context of contexts) {
      const before = base(kase, context);
      const after = head(kase, context);
      result.judged += 1;
      const delta = severityOf(after) - severityOf(before);
      if (delta === 0) continue;
      const difference: Difference = {
        case: kase.id,
        family: kase.family,
        context: context.id,
        kind: kase.kind,
        input: fill(kase.input, context),
        base: before,
        head: after,
      };
      if (delta > 0) {
        result.stricter.push(difference);
        continue;
      }
      const allowance = allowances.find(
        (a) =>
          a.case === difference.case &&
          a.context === difference.context &&
          a.input === difference.input,
      );
      if (allowance) {
        used.add(allowance);
        result.allowed.push({ ...difference, reason: allowance.reason });
      } else {
        result.looser.push(difference);
      }
    }
  }
  result.stale = allowances.filter((a) => !used.has(a));
  return result;
}

/** True when the comparison should fail the check: a looser case or a stale allowance. */
export const fails = (comparison: Comparison): boolean =>
  comparison.looser.length > 0 || comparison.stale.length > 0;

const shown = (input: string) =>
  input.length > 300
    ? `${input.slice(0, 140)} … ${input.slice(-140)} (${input.length} chars)`
    : input;

/** One difference as text: the case, where, what was judged, and both verdicts. */
export function describeDifference(d: Difference): string {
  return [
    `${d.case} [${d.context}] ${d.kind}: ${shown(d.input)}`,
    `  base: ${describeVerdict(d.base)}`,
    `  head: ${describeVerdict(d.head)}`,
  ].join("\n");
}

/** The failure message: every looser case with both verdicts, and every stale allowance. */
export function failureReport(comparison: Comparison): string {
  const parts: string[] = [];
  if (comparison.looser.length > 0) {
    parts.push(
      `${comparison.looser.length} case(s) get a looser verdict on the head than on the base.`,
      "The classifier may only add asks. Make the change stricter, or, if the loosening is",
      "intended, add an entry to packages/providers/test/harden-compare/allowances.json naming",
      "the case, the context and the input, with the reason.",
      "",
      ...comparison.looser.map(describeDifference),
    );
  }
  if (comparison.stale.length > 0) {
    parts.push(
      "",
      `${comparison.stale.length} allowance(s) match no looser case: remove them.`,
      ...comparison.stale.map((a) => `  ${a.case} [${a.context}]: ${shown(a.input)}`),
    );
  }
  return parts.join("\n");
}

/**
 * The job summary, in Markdown: the counts, what the pull request changed in the harness's
 * committed files (`./base-harness`), then every difference by kind.
 */
export function summary(
  comparison: Comparison,
  cases: number,
  contexts: number,
  changes: HarnessChanges = NO_CHANGES,
): string {
  const lines = [
    "## Approval classifier: base against head",
    "",
    `${cases} cases in ${contexts} contexts: ${comparison.judged} judgements by each classifier.`,
    "",
    "| Result | Count |",
    "|---|---|",
    `| Looser (fails) | ${comparison.looser.length} |`,
    `| Looser, allowed | ${comparison.allowed.length} |`,
    `| Stale allowances (fails) | ${comparison.stale.length} |`,
    `| Stricter | ${comparison.stricter.length} |`,
    `| Allowances added by this pull request | ${changes.added.length} |`,
    `| Corpus cases removed or changed (still judged) | ${changes.removed.length} |`,
    ...changesSummary(changes),
  ];
  const block = (title: string, items: readonly Difference[]) => {
    if (items.length === 0) return;
    lines.push("", `### ${title}`, "", "```");
    const listed = items.slice(0, 200);
    lines.push(...listed.map(describeDifference));
    if (items.length > listed.length) lines.push(`… and ${items.length - listed.length} more`);
    lines.push("```");
  };
  block("Looser", comparison.looser);
  block("Looser, allowed", comparison.allowed);
  block("Stricter", comparison.stricter);
  if (comparison.stale.length > 0) {
    lines.push("", "### Stale allowances", "");
    for (const a of comparison.stale) lines.push(`- \`${a.case}\` [${a.context}]`);
  }
  return `${lines.join("\n")}\n`;
}
