import { createHash } from "node:crypto";
import type { DashboardAssessment, DashboardQuestionFacts } from "@codeden/contracts";
import { redactSecrets } from "@codeden/contracts";
import type { PrFacts } from "./facts";
import { scorePr } from "./scoring";
import type { Draft } from "./sources";
import type { StoredAssessment, StoredFiles } from "./store";
import { type BriefInput, itemFactsSummary, prFactsSummary } from "./summary";

/**
 * An item's brief and scores (`docs/codeharden-dashboard.md`): the model's part is reused while
 * the item's content hash is the same, so a brief is written again only when what it describes
 * changed (a new head, checks, review state, the question's text) or on Refresh.
 */

/** The hash of what an item's brief describes. */
export function contentHash(
  draft: Draft,
  facts: PrFacts | null,
  question: DashboardQuestionFacts | null,
): string {
  const s = facts?.shown;
  const what = {
    kind: draft.kind,
    title: draft.title,
    pr: s
      ? [
          s.headSha,
          s.checks,
          s.failingChecks,
          s.reviewDecision,
          s.approvals,
          s.mergeable,
          s.draft,
          facts?.filesRead,
        ]
      : null,
    inbox: draft.inbox ? [draft.inbox.title, draft.inbox.body, draft.inbox.attempts ?? 1] : null,
    factory: draft.factory
      ? [draft.factory.need, draft.factory.reason, draft.factory.specVersion]
      : null,
    held: draft.held ? [draft.held.reason] : null,
    question: question ? [question.text, question.options] : null,
  };
  return createHash("sha256").update(JSON.stringify(what)).digest("hex").slice(0, 32);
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
        body: draft.inbox?.body ?? draft.factory?.reason ?? draft.held?.reason ?? null,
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
}): BriefInput {
  const { draft, facts } = input;
  const data: BriefInput["data"] = [{ label: "Title", text: draft.title }];
  const factLines: string[] = [];
  let base: BriefInput["base"] = null;
  if (facts) {
    const s = facts.shown;
    const scores = scorePr(facts, null);
    base = { confidence: scores.confidence.value, risk: scores.risk.value };
    factLines.push(
      `Pull request #${s.number}, ${s.headBranch} into ${s.baseBranch}${facts.sync ? " (an upstream sync)" : ""}${s.draft ? ", a draft" : ""}.`,
      `Checks: ${s.checks.passed} passed, ${s.checks.failed} failed, ${s.checks.pending} running, of ${s.checks.total}.`,
      `Review decision: ${s.reviewDecision}; approvals from people with write access: ${s.approvals}.`,
      `Mergeable: ${s.mergeable}. Author trusted: ${facts.trustedAuthor ? "yes" : "no"}.`,
      facts.filesRead
        ? `Size: +${s.additions} -${s.deletions} in ${s.changedFiles} files; ${facts.tests} test files, ${facts.source} source files.`
        : "Changed files: not read yet.",
      `Sensitive areas: ${s.sensitive.join(", ") || "none"}. Protected paths: ${s.protectedPaths.length}.`,
    );
    if (input.files) {
      data.push({ label: "Changed files", text: input.files.paths.slice(0, 120).join("\n") });
    }
  }
  if (input.need) factLines.push(`What is needed: ${input.need}.`);
  if (input.question)
    data.push({
      label: "Question",
      text: `${input.question.text}\nOptions: ${input.question.options.join(" | ")}`,
    });
  const body = draft.inbox?.body ?? draft.factory?.reason ?? draft.held?.reason ?? null;
  if (body) data.push({ label: "Details", text: body });
  return {
    kind: draft.kind,
    project: redactSecrets(input.project),
    facts: factLines,
    data,
    base,
  };
}
