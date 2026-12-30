import {
  VERIFICATION_PROPOSAL_TEXT_MAX,
  type VerificationCause,
  type VerificationLesson,
  type VerificationLessonEffect,
  type VerificationLessonFigures,
  type VerificationProcessCause,
  type VerificationProcessEvent,
  type VerificationProcessFixKind,
} from "@codeden/contracts";
import type { Correction, FailureOccurrence } from "./learning-failures";

/**
 * The issue texts of the learning loop's proposals (`docs/codeharden-verification-design.md`
 * §3.4), written by code from the record's facts: causes, counts, pull request numbers, commits,
 * check names and file paths. Never a finding's, a comment's or an outside tool's words, and
 * never a command to allow. The one text that isn't code's is an `AGENTS.md` proposal's lesson,
 * which came from the project's own trusted reviews and already reaches briefs.
 */

const FOOTER =
  "Proposed by CodeHarden's verification learning loop. Written by code from the verification record's facts; nothing here was written by a model or copied from a comment.";

/** A path or folder fit to quote: plain characters only, else left out. */
const SAFE_PATH = /^[\w@+.,=-]+(?:\/[\w@+.,=-]+)*$/;
export const safePath = (path: string | null): string | null =>
  path && path.length <= 200 && SAFE_PATH.test(path) ? path : null;

const where = (area: string | null) => {
  const safe = safePath(area);
  return safe ? `\`${safe}\`` : "the repository";
};

const day = (iso: string) => iso.slice(0, 10);
const per10 = (f: VerificationLessonFigures) =>
  f.per10 === null ? "no runs" : `${f.per10.toFixed(1)} per 10 runs (${f.failures} of ${f.runs})`;
const minutes = (ms: number) => `${Math.round(ms / 60_000)} min`;

const cap = (text: string) =>
  text.length <= VERIFICATION_PROPOSAL_TEXT_MAX
    ? text
    : `${text.slice(0, VERIFICATION_PROPOSAL_TEXT_MAX - 1)}…`;

/** At most `n` lines, with a count of the rest. */
function list(lines: string[], n = 15): string[] {
  return lines.length <= n ? lines : [...lines.slice(0, n), `- … and ${lines.length - n} more`];
}

/** A code check's issue: the cause, where, the occurrences, the corrections, the files. */
export function codeCheckText(
  cause: VerificationCause,
  area: string | null,
  failures: readonly FailureOccurrence[],
  fixes: readonly Correction[],
  windowDays: number | null,
  effect?: VerificationLessonEffect,
): { title: string; text: string } {
  const title = `Add a code check for \`${cause}\` in ${where(area)}`.slice(0, 200);
  const occurrences = failures.map(
    (f) =>
      `- #${f.prNumber} at \`${f.headSha.slice(0, 7)}\`: ${f.what === "finding" ? "a reviewer's finding" : `check \`${f.what}\` failed`} (${day(f.at)})`,
  );
  const corrected = fixes.map(
    (c) => `- #${c.prNumber}: \`${c.what}\` fixed by ${c.by.replace(/_/g, " ")} (${day(c.at)})`,
  );
  const files = [
    ...new Set(failures.flatMap((f) => (safePath(f.path) ? [`- \`${f.path}\``] : []))),
  ];
  const why = effect
    ? `A lesson for this cause was retired: it had no effect (before ${per10(effect.before)}, after ${per10(effect.after)}).`
    : `Verification recorded the cause \`${cause}\` ${new Set(failures.map((f) => f.runId)).size} times in ${windowDays} days in ${where(area)}.`;
  const text = [
    why,
    "A check that fails by itself catches it next time, where another line of instructions can be read and skipped. Write a test or a lint rule that fails on this kind of mistake.",
    "Occurrences:",
    ...list(occurrences),
    ...(corrected.length ? ["Corrections recorded:", ...list(corrected)] : []),
    ...(files.length ? ["Files named:", ...list(files)] : []),
    FOOTER,
  ].join("\n\n");
  return { title, text: cap(text) };
}

const FIX_TEXT: Record<VerificationProcessFixKind, string> = {
  guidance_line:
    "A guidance line in `AGENTS.md` that tells agents which form to use instead (for example, one plain command per call), so sessions stop waiting on it.",
  allowed_command:
    "A person reviews the commands that waited and decides whether a narrow allowed command or a permission setting fits. This text names no command: a person writes that.",
  setting:
    "A look at the settings that stop sessions (permission level, limits), so work isn't stopped and resumed.",
  runner_look:
    "A look at the runner's restarts (its logs, the machine's sleep and updates), so builders aren't cut off.",
  merge_order:
    "Merging in the order the Verification page suggests, so a merge doesn't leave the next pull request conflicting.",
};

/** A process fix's issue: the cause, how often, the time lost, the kind of fix. */
export function processFixText(
  cause: VerificationProcessCause,
  commandClass: VerificationProcessEvent["commandClass"],
  fixKind: VerificationProcessFixKind,
  events: readonly VerificationProcessEvent[],
  lostMs: number,
  windowDays: number,
): { title: string; text: string } {
  const what = commandClass ? ` (${commandClass} commands)` : "";
  const title = `Process fix: \`${cause}\`${what}`.slice(0, 200);
  const occurrences = events.map(
    (e) =>
      `- ${day(e.endedAt)}: ${minutes(e.waitedMs)}${e.prNumber ? ` on #${e.prNumber}` : ""}${e.action ? `, ${e.action}` : ""}`,
  );
  const text = [
    `Verification recorded \`${cause}\`${what} ${events.length} times in ${windowDays} days, ${minutes(lostMs)} lost in all.`,
    `The kind of fix that fits: ${FIX_TEXT[fixKind]}`,
    "Occurrences:",
    ...list(occurrences),
    FOOTER,
  ].join("\n\n");
  return { title, text: cap(text) };
}

/** An `AGENTS.md` proposal's issue: the lesson, its cause, its figures, the line to add. */
export function agentsMdText(
  lesson: VerificationLesson,
  effect: VerificationLessonEffect,
): { title: string; text: string } {
  const line = lesson.text.replace(/`{3,}/g, "'''");
  const title = `Add a lesson to AGENTS.md: \`${lesson.cause}\` in ${where(lesson.area)}`.slice(
    0,
    200,
  );
  const text = [
    `This lesson from the project's own verified reviews has reduced \`${lesson.cause}\` in ${where(lesson.area)} for 60 days in a row: before ${per10(effect.before)}, after ${per10(effect.after)}.`,
    "Kept in `AGENTS.md`, every computer and every agent reads it, while the verification record belongs to this computer. Once the pull request that closes this issue merges, the lesson leaves the briefs and is still measured.",
    "Line to add to `AGENTS.md`:",
    ["```text", `- ${line}`, "```"].join("\n"),
    FOOTER.replace(
      "nothing here was written by a model",
      "nothing here but the lesson was written by a model",
    ),
  ].join("\n\n");
  return { title, text: cap(text) };
}
