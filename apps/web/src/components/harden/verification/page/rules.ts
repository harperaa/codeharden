import { hardenDocsUrl } from "@codeden/contracts";

/**
 * The six rules of `docs/codeharden-verification.md`, in its order and worded as its headings
 * (`## 1. Done means proven` …). `apps/web/test/harden-verification-rules.test.tsx` reads the doc
 * and fails when a heading is renamed, moved, added or removed without this list following.
 */
export interface VerificationRule {
  /** The rule's number in the doc, 1 to 6. */
  n: number;
  /** The heading's words after the number. */
  title: string;
  /** GitHub's anchor for the heading, so a card can open that section of the doc. */
  docAnchor: string;
}

export const VERIFICATION_RULES: readonly VerificationRule[] = [
  { n: 1, title: "Done means proven", docAnchor: "1-done-means-proven" },
  {
    n: 2,
    title: "Use it the way a person would",
    docAnchor: "2-use-it-the-way-a-person-would",
  },
  {
    n: 3,
    title: "The builder does not grade its own work",
    docAnchor: "3-the-builder-does-not-grade-its-own-work",
  },
  {
    n: 4,
    title: "Irreversible steps get a person or a hard block",
    docAnchor: "4-irreversible-steps-get-a-person-or-a-hard-block",
  },
  {
    n: 5,
    title: "Every correction becomes a check",
    docAnchor: "5-every-correction-becomes-a-check",
  },
  { n: 6, title: "Code before model calls", docAnchor: "6-code-before-model-calls" },
];

/** The rule's section of the doc, as GitHub shows it. */
export function ruleDocUrl(rule: VerificationRule): string {
  return `${hardenDocsUrl("codeharden-verification.md")}#${rule.docAnchor}`;
}

/** The page's All projects section, which holds the measures of rule 1 (first pass, escapes…). */
export const ALL_PROJECTS_ID = "verification-all";
