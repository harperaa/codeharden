import {
  PROPOSAL_REPEAT_COUNT,
  PROPOSAL_WINDOW_DAYS,
  type VerificationCause,
  type VerificationLesson,
  type VerificationLessonEffect,
  type VerificationProcessCause,
  type VerificationProcessEvent,
  type VerificationProcessFixKind,
  type VerificationProposal,
} from "@codeden/contracts";
import type { Correction, FailureOccurrence } from "./learning-failures";
import { AREA_MAX } from "./learning-rules";
import { agentsMdText, codeCheckText, processFixText } from "./learning-texts";

/**
 * When the learning loop proposes something (`docs/codeharden-verification-design.md` §3.4,
 * steps 5 to 7), decided by code: a cause three times in 30 days in one area, a lesson retired for
 * no effect, a process cause three times in 30 days, a lesson that reduced its cause for 60 days.
 * A proposal is never filed by code; a person's click does that.
 */

const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * Causes no code check can prevent: a person's protected path, the infrastructure, and a cause
 * code couldn't name. They are never proposed as a check.
 */
export const NOT_A_CHECK: ReadonlySet<VerificationCause> = new Set([
  "protected_path",
  "reviewer_stalled",
  "provider_unavailable",
  "github_error",
  "conflict",
  "ci_stuck",
  "ci_unconfirmed",
  "ci_not_started",
  "no_safe_place",
  "other",
]);

/** A proposal before it is recorded: everything but its id, state and times. */
export type ProposalDraft = Omit<
  VerificationProposal,
  | "id"
  | "state"
  | "issue"
  | "pr"
  | "decisions"
  | "dismissedReason"
  | "importedFrom"
  | "createdAt"
  | "changedAt"
>;

/** A lesson's area fits a proposal (lessons recorded before phase 5 have no length limit). */
const fitsArea = (area: string | null) => area === null || area.length <= AREA_MAX;

/** Whether a failure's folder is a lesson's area or under it; an unknown folder is in none. */
const inArea = (folder: string | null, area: string | null) =>
  area === null || (folder !== null && (folder === area || folder.startsWith(`${area}/`)));

/**
 * The key of a code check proposal for a cause in an area. An unknown area has no third part, so
 * it can't be a folder's: git can store a folder named `*`.
 */
export const codeCheckKey = (cause: string, area: string | null) =>
  area === null ? `code_check:${cause}` : `code_check:${cause}:${area}`;

/**
 * Keys recorded for the same proposal by an earlier build: an unknown area was `*`. They still
 * block and set the cutoff, so a proposal recorded under one isn't offered again.
 */
const earlierKeys = (cause: string, area: string | null) =>
  area === null ? [`code_check:${cause}:*`] : [];

/** Whether a key may be proposed now, and what counts towards it: only what came after the last. */
function keyState(
  existing: readonly VerificationProposal[],
  key: string,
  also: readonly string[] = [],
): { blocked: boolean; since: number } {
  const same = existing.filter((p) => p.key === key || also.includes(p.key));
  const blocked = same.some((p) => p.state === "open" || p.state === "filed");
  const since = Math.max(0, ...same.map((p) => Date.parse(p.createdAt)));
  return { blocked, since };
}

/** Code check proposals for causes that came back `PROPOSAL_REPEAT_COUNT` times in one area. */
export function codeCheckProposals(
  projectId: string,
  failures: readonly FailureOccurrence[],
  fixes: readonly Correction[],
  existing: readonly VerificationProposal[],
  now: number,
): ProposalDraft[] {
  const from = now - PROPOSAL_WINDOW_DAYS * DAY_MS;
  const groups = new Map<string, FailureOccurrence[]>();
  for (const f of failures) {
    if (NOT_A_CHECK.has(f.cause)) continue;
    const at = Date.parse(f.at);
    if (at < from || at > now) continue;
    const key = codeCheckKey(f.cause, f.area);
    groups.set(key, [...(groups.get(key) ?? []), f]);
  }
  const out: ProposalDraft[] = [];
  for (const [key, all] of groups) {
    const head = all[0] as FailureOccurrence;
    const { blocked, since } = keyState(existing, key, earlierKeys(head.cause, head.area));
    if (blocked) continue;
    const list = all.filter((f) => Date.parse(f.at) > since);
    // One per run: a run whose check and finding both had the cause is one occurrence.
    const runs = new Set(list.map((f) => f.runId));
    if (runs.size < PROPOSAL_REPEAT_COUNT) continue;
    const first = list[0] as FailureOccurrence;
    const prs = new Set(list.map((f) => f.prNumber));
    const fixed = fixes.filter((c) => c.cause === first.cause && prs.has(c.prNumber));
    out.push({
      projectId,
      kind: "code_check",
      cause: first.cause,
      area: first.area,
      key,
      ...codeCheckText(first.cause, first.area, list, fixed, PROPOSAL_WINDOW_DAYS),
      count: runs.size,
      lostMs: null,
      fixKind: null,
      lessonId: null,
      figures: null,
      example: null,
    });
  }
  return out;
}

/** A code check proposal for a lesson retired for having no effect (§3.4, step 5). */
export function retiredLessonProposal(
  lesson: VerificationLesson,
  effect: VerificationLessonEffect,
  failures: readonly FailureOccurrence[],
  fixes: readonly Correction[],
  existing: readonly VerificationProposal[],
  /** The runs the effect's "after" figures counted (`lessonAfterRuns`). */
  afterRuns: ReadonlySet<string>,
): ProposalDraft | null {
  // The lesson is still retired; only no check is proposed for a cause no check can prevent.
  if (lesson.cause === null || NOT_A_CHECK.has(lesson.cause) || !fitsArea(lesson.area)) return null;
  const key = `code_check:lesson:${lesson.id}`;
  if (existing.some((p) => p.key === key)) return null;
  const cause = lesson.cause;
  // The runs the effect measured after it entered briefs, and in them the lesson's cause in its
  // area: a run that started before (counted "before") isn't named, even if its check failed later.
  const list = failures.filter(
    (f) => afterRuns.has(f.runId) && f.cause === cause && inArea(f.area, lesson.area),
  );
  const prs = new Set(list.map((f) => f.prNumber));
  return {
    projectId: lesson.projectId,
    kind: "code_check",
    cause,
    area: lesson.area,
    key,
    ...codeCheckText(
      cause,
      lesson.area,
      list,
      fixes.filter((c) => c.cause === cause && prs.has(c.prNumber)),
      null,
      effect,
    ),
    count: new Set(list.map((f) => f.runId)).size,
    lostMs: null,
    fixKind: null,
    lessonId: lesson.id,
    figures: { before: effect.before.per10, after: effect.after.per10 },
    example: null,
  };
}

/** The kind of fix code chooses for a process cause (§3.4, step 6). */
export function processFixKind(
  cause: VerificationProcessCause,
  commandClass: VerificationProcessEvent["commandClass"],
): VerificationProcessFixKind {
  switch (cause) {
    case "approval_wait":
      return commandClass === "compound" ? "guidance_line" : "allowed_command";
    case "stopped_resumed":
      return "setting";
    case "builder_restarted":
      return "runner_look";
    case "push_after_ready":
      return "guidance_line";
    case "merge_conflict":
      return "merge_order";
  }
}

/** Process fix proposals for process causes that came back `PROPOSAL_REPEAT_COUNT` times. */
export function processFixProposals(
  projectId: string,
  events: readonly VerificationProcessEvent[],
  existing: readonly VerificationProposal[],
  now: number,
): ProposalDraft[] {
  const from = now - PROPOSAL_WINDOW_DAYS * DAY_MS;
  const groups = new Map<string, VerificationProcessEvent[]>();
  for (const e of events) {
    const at = Date.parse(e.endedAt);
    if (e.projectId !== projectId || at < from || at > now) continue;
    // An approval's wait is grouped by the command's form; the other causes by cause alone.
    const sub = e.cause === "approval_wait" ? (e.commandClass ?? "*") : "*";
    const key = `process_fix:${e.cause}:${sub}`;
    groups.set(key, [...(groups.get(key) ?? []), e]);
  }
  const out: ProposalDraft[] = [];
  for (const [key, all] of groups) {
    const { blocked, since } = keyState(existing, key);
    if (blocked) continue;
    const list = all.filter((e) => Date.parse(e.endedAt) > since);
    if (list.length < PROPOSAL_REPEAT_COUNT) continue;
    const first = list[0] as VerificationProcessEvent;
    const commandClass = first.cause === "approval_wait" ? first.commandClass : null;
    const fixKind = processFixKind(first.cause, commandClass);
    const lostMs = list.reduce((sum, e) => sum + e.waitedMs, 0);
    out.push({
      projectId,
      kind: "process_fix",
      cause: first.cause,
      area: null,
      key,
      ...processFixText(first.cause, commandClass, fixKind, list, lostMs, PROPOSAL_WINDOW_DAYS),
      count: list.length,
      lostMs,
      fixKind,
      lessonId: null,
      figures: null,
      example: null,
    });
  }
  return out;
}

/** The `AGENTS.md` proposal for a lesson that reduced its cause for 60 days (§3.4, step 7). */
export function agentsMdProposal(
  lesson: VerificationLesson,
  effect: VerificationLessonEffect,
  existing: readonly VerificationProposal[],
): ProposalDraft | null {
  if (lesson.cause === null || !fitsArea(lesson.area)) return null;
  // Proposed once: a dismissed line isn't offered again.
  const key = `agents_md_line:${lesson.id}`;
  if (existing.some((p) => p.key === key)) return null;
  return {
    projectId: lesson.projectId,
    kind: "agents_md_line",
    cause: lesson.cause,
    area: lesson.area,
    key,
    ...agentsMdText(lesson, effect),
    count: effect.after.runs,
    lostMs: null,
    fixKind: null,
    lessonId: lesson.id,
    figures: { before: effect.before.per10, after: effect.after.per10 },
    example: null,
  };
}
