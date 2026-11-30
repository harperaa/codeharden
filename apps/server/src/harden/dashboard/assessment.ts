import { createHash } from "node:crypto";
import type { DashboardAssessment, DashboardQuestionFacts } from "@codeden/contracts";
import { redactSecrets } from "@codeden/contracts";
import type { PrFacts } from "./facts";
import { scorePr } from "./scoring";
import { type Draft, draftBody } from "./sources";
import type { StoredAssessment, StoredFiles } from "./store";
import { type BriefInput, itemFactsSummary, prFactsSummary } from "./summary";

/**
 * An item's brief and scores (`docs/codeharden-dashboard.md`): the model's part is reused while
 * the item's content hash is the same, so a brief is written again only when what it describes
 * changed (a new head, checks, review state, the question's text) or on Refresh.
 */

/**
 * The hash of what an item's brief is made from: exactly what the model is given
 * (`briefInput`), so any change to it (head, checks, review, trust, protected paths, branches,
 * sizes, the text) writes the brief again, and nothing else does.
 */
export function contentHash(input: BriefInput, head: string | null): string {
  return createHash("sha256").update(JSON.stringify({ input, head })).digest("hex").slice(0, 32);
}

/** The assessment shown now: the model's part when cached for this hash, the facts otherwise. */
export function assess(input: {
  draft: Draft;
  facts: PrFacts | null;
  stored: StoredAssessment | null;
  hash: string;
  project: string;
  need: string | null;
  now: Date;
}): DashboardAssessment {
  const { draft, facts, hash } = input;
  const model = input.stored?.hash === hash ? input.stored.model : null;
  const computedAt = (model ? input.stored?.at : null) ?? input.now.toISOString();
  if (facts) {
    const scores = scorePr(
      facts,
      model
        ? { confidenceDelta: model.confidenceDelta, riskDelta: model.riskDelta, note: model.note }
        : null,
    );
    return {
      confidence: scores.confidence,
      risk: scores.risk,
      summary:
        model?.summary ??
        prFactsSummary(
          facts,
          { confidence: scores.confidence.value, risk: scores.risk.value },
          draft.title,
          draft.issue ? { number: draft.issue.number, title: draft.issue.title ?? null } : null,
        ),
      head: facts.shown.headSha,
      computedAt,
    };
  }
  return {
    confidence: null,
    risk: null,
    summary:
      model?.summary ??
      itemFactsSummary({
        kind: draft.kind,
        title: draft.title,
        need: input.need,
        body: draftBody(draft),
        project: input.project,
      }),
    head: null,
    computedAt,
  };
}

/** What the model is given for an item: facts as facts, every text from others as data. */
export function briefInput(input: {
  draft: Draft;
  facts: PrFacts | null;
  files: StoredFiles | null;
  question: DashboardQuestionFacts | null;
  project: string;
  need: string | null;
  /** Code's own words on what the Dashboard offers for it ("Merge isn't offered here: …"). */
  note?: string | null;
  /** Whether it waits on the owner, and how pressing it is. */
  needsYou?: boolean;
  priority?: string;
}): BriefInput {
  const { draft, facts } = input;
  const data: BriefInput["data"] = [{ label: "Title", text: draft.title }];
  const factLines: string[] = [];
  let base: BriefInput["base"] = null;
  if (input.needsYou !== undefined) {
    factLines.push(
      `Waits on the owner: ${input.needsYou ? "yes" : "no"}${input.priority ? `; priority ${input.priority}` : ""}.`,
    );
  }
  if (facts) {
    const s = facts.shown;
    const scores = scorePr(facts, null);
    base = { confidence: scores.confidence.value, risk: scores.risk.value };
    // Branch names are written by whoever opened the pull request: data, never facts.
    data.push({ label: "Branches", text: `${s.headBranch} into ${s.baseBranch}` });
    factLines.push(
      `Pull request #${s.number}${facts.sync ? " (an upstream sync)" : ""}${s.draft ? ", a draft" : ""}.`,
      `Checks: ${s.checks.passed} passed, ${s.checks.failed} failed, ${s.checks.pending} running, ${s.checks.skipped ?? 0} skipped or neutral, of ${s.checks.total}.`,
      `Review decision: ${s.reviewDecision}; approvals from people with write access: ${s.approvals}.`,
      `Mergeable: ${s.mergeable}. Author trusted: ${facts.trustedAuthor ? "yes" : "no"}.`,
      facts.filesRead
        ? `Size: +${s.additions} -${s.deletions} in ${s.changedFiles} files; ${facts.tests} test files, ${facts.source} other files.`
        : "Changed files: not read yet.",
      `Sensitive areas: ${s.sensitive.join(", ") || "none"}. Protected paths changed: ${s.protectedPaths.length}.`,
    );
    // Check and path names are written in the project by others: data, never facts.
    if (s.failingChecks.length) {
      data.push({ label: "Failing checks", text: s.failingChecks.join("\n") });
    }
    if (s.protectedPaths.length) {
      data.push({ label: "Protected paths changed", text: s.protectedPaths.join("\n") });
    }
    if (input.files) {
      data.push({ label: "Changed files", text: input.files.paths.slice(0, 120).join("\n") });
    }
  }
  if (input.note) factLines.push(`On the dashboard: ${input.note}`);
  // What is needed can quote an inbox title or a hold's reason: data too.
  if (input.need) data.push({ label: "What is needed", text: input.need });
  if (input.question)
    data.push({
      label: "Question",
      text: `${input.question.text}\nOptions: ${input.question.options.join(" | ")}`,
    });
  const body = draftBody(draft);
  if (body) data.push({ label: "Details", text: body });
  return {
    kind: draft.kind,
    project: redactSecrets(input.project),
    facts: factLines,
    data,
    base,
  };
}
