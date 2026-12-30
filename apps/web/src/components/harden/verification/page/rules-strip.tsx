import { BadgeCheck, Braces, Lock, MousePointerClick, Repeat, Scale } from "lucide-react";
import type { ComponentType } from "react";
import { ALL_PROJECTS_ID, ruleDocUrl, VERIFICATION_RULES, type VerificationRule } from "./rules";

/**
 * "The six rules" strip at the top of the Verification page: one card per rule of
 * `docs/codeharden-verification.md`. A card goes to the part of the page that holds the rule's
 * records when there is one on show (rule 1's measures are the All projects section); otherwise
 * it opens the rule's section of the doc.
 */

const ICONS: Record<number, ComponentType<{ className?: string }>> = {
  1: BadgeCheck,
  2: MousePointerClick,
  3: Scale,
  4: Lock,
  5: Repeat,
  6: Braces,
};

/** The id of the page section that holds a rule's records, where there is one. */
const PAGE_SECTIONS: Record<number, string> = { 1: ALL_PROJECTS_ID };

const CARD =
  "flex h-full flex-col gap-2 rounded-lg border border-border bg-background p-3 transition-colors hover:bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring";

function RuleCard({ rule, onPage }: { rule: VerificationRule; onPage: string | null }) {
  const Icon = ICONS[rule.n] ?? BadgeCheck;
  const name = `Rule ${rule.n}: ${rule.title}`;
  const inner = (
    <>
      <div className="flex items-start justify-between gap-2">
        <div>
          <div className="text-[10px] font-semibold uppercase tracking-wider text-muted-foreground">
            Rule
          </div>
          <div className="text-2xl font-semibold leading-tight tabular-nums">
            {String(rule.n).padStart(2, "0")}
          </div>
        </div>
        <span
          className="flex size-9 shrink-0 items-center justify-center rounded-md bg-primary/10 text-primary"
          aria-hidden="true"
        >
          <Icon className="size-5" />
        </span>
      </div>
      <div className="mt-auto text-xs font-medium leading-snug">{rule.title}</div>
    </>
  );
  if (onPage) {
    return (
      <a
        className={CARD}
        href={`#${onPage}`}
        aria-label={`${name}, its measures on this page`}
        data-testid="verification-rule"
        onClick={(e) => {
          // The page scrolls inside its own container; leave the router's location alone.
          e.preventDefault();
          document.getElementById(onPage)?.scrollIntoView({ behavior: "smooth", block: "start" });
        }}
      >
        {inner}
      </a>
    );
  }
  return (
    <a
      className={CARD}
      href={ruleDocUrl(rule)}
      target="_blank"
      rel="noreferrer"
      aria-label={`${name}, in the verification doc`}
      data-testid="verification-rule"
    >
      {inner}
    </a>
  );
}

export function RulesStrip({ recordsShown }: { recordsShown: boolean }) {
  return (
    <section
      aria-label="The six rules"
      className="space-y-2 border-b border-border px-3 py-3"
      data-testid="verification-rules"
    >
      <h2 className="text-sm font-semibold">The six rules</h2>
      {/* Wraps evenly: two cards a row on a phone, three on a narrow window, all six when wide. */}
      <ol className="grid grid-cols-2 gap-2 sm:grid-cols-3 xl:grid-cols-6">
        {VERIFICATION_RULES.map((rule) => (
          <li key={rule.n} className="min-w-0">
            <RuleCard rule={rule} onPage={recordsShown ? (PAGE_SECTIONS[rule.n] ?? null) : null} />
          </li>
        ))}
      </ol>
    </section>
  );
}
