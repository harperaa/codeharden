import type { DashboardItemState, DashboardMergeAck } from "@codeden/contracts";
import type { PrFacts } from "./facts";

/**
 * When the Dashboard offers Merge (`docs/codeharden-dashboard.md`, "Actions and their guards"),
 * in two tiers. The menu and the action route both read these, from the same item.
 *
 * 1. **Never offered, never merged from here** (`mergeBlockers`): a failed check, no real passing
 *    check or checks still running, conflicts, changes requested, an upstream sync, a security
 *    hold on its session, a draft, a linked issue on hold, changed files not read yet (nothing
 *    can be acknowledged about files nobody has seen), or a review it still needs.
 * 2. **Offered with an acknowledgement** (`mergeAcknowledgements`): reasons a person can judge
 *    for themselves: protected or sensitive paths, an untrusted author, a very large change,
 *    source changed without tests, a file list cut short. The confirm lists each with its
 *    specifics and one checkbox each; the route refuses a merge that didn't acknowledge exactly
 *    the set it computes now. The scores stay capped as before: only the button changes.
 */

/** Lines changed (added + removed) above which a change counts as very large. */
export const LARGE_CHANGE_LINES = 2000;
/** Files changed above which a change counts as very large. */
export const LARGE_CHANGE_FILES = 50;

const STATES: ReadonlySet<DashboardItemState> = new Set(["ready", "waiting"]);

/** Why Merge is never offered here for this pull request; empty when it may be. */
export function mergeBlockers(
  f: PrFacts,
  state: DashboardItemState,
  opts: { securityHold: boolean },
): string[] {
  const s = f.shown;
  const out: string[] = [];
  if (f.sync) out.push("an upstream sync: the owner decides");
  if (opts.securityHold) out.push("its session is on a security hold");
  if (s.draft) out.push("it is a draft");
  if (s.checks.failed > 0) out.push("a check failed");
  else if (s.checks.pending > 0) out.push("checks are still running");
  else if (s.checks.passed === 0) out.push("no check passed");
  if (s.mergeable === "conflicting") out.push("it conflicts with its base");
  if (s.reviewDecision === "changes_requested") out.push("changes were requested");
  if (f.held) out.push("a linked issue is on hold");
  if (!f.filesRead) out.push("its changed files aren't read yet");
  if (s.headSha === null) out.push("its head commit isn't known");
  if (out.length === 0 && !STATES.has(state)) {
    out.push(
      state === "review_required"
        ? "it needs a review"
        : state === "in_progress"
          ? "the factory is still working on it"
          : "it isn't ready to merge",
    );
  }
  return out;
}

const list = (items: readonly string[], max = 3) =>
  items.length > max
    ? `${items.slice(0, max).join(", ")} and ${items.length - max} more`
    : items.join(", ");

/**
 * What a merge asks the person to acknowledge, with the specifics, in a fixed order. Computed
 * from the head's facts only, so the same head and fingerprint give the same set.
 */
export function mergeAcknowledgements(f: PrFacts): DashboardMergeAck[] {
  const s = f.shown;
  const out: DashboardMergeAck[] = [];
  if (s.protectedPaths.length > 0) {
    out.push({
      id: "protected_paths",
      reason: `Changes protected paths: ${list(s.protectedPaths)}.`,
      confirm: `I reviewed the changes to ${list(s.protectedPaths)}`,
    });
  }
  if (s.sensitive.length > 0) {
    out.push({
      id: "sensitive_areas",
      reason: `Touches ${s.sensitive.join(", ")}.`,
      confirm: `I reviewed what it changes in ${s.sensitive.join(", ")}`,
    });
  }
  if (!f.trustedAuthor) {
    const who = s.author ?? "an unknown author";
    out.push({
      id: "untrusted_author",
      reason: `The author, ${who}, is not on the project's trusted list.`,
      confirm: `I trust ${who} for this change`,
    });
  }
  const lines = (s.additions ?? 0) + (s.deletions ?? 0);
  const files = s.changedFiles ?? 0;
  if (f.filesRead && (lines > LARGE_CHANGE_LINES || files > LARGE_CHANGE_FILES)) {
    out.push({
      id: "large_change",
      reason: `A very large change: +${s.additions ?? 0} −${s.deletions ?? 0} in ${files} files.`,
      confirm: "I reviewed this large change",
    });
  }
  if (f.filesRead && !f.docsOnly && f.source > 0 && f.tests === 0) {
    out.push({
      id: "no_tests",
      reason: `${f.source} source file${f.source === 1 ? "" : "s"} changed and no test changed.`,
      confirm: "I accept this change without new or changed tests",
    });
  }
  if (f.truncated) {
    out.push({
      id: "files_truncated",
      reason: "More files changed than were read: a protected path can't be ruled out.",
      confirm: "I reviewed the full list of changed files on GitHub",
    });
  }
  // Within the contract's lengths, however long the paths are.
  return out.map((a) => ({
    ...a,
    reason: a.reason.slice(0, 400),
    confirm: a.confirm.slice(0, 300),
  }));
}

/** The row's note when Merge isn't offered. */
export function mergeNote(blockers: readonly string[]): string | null {
  if (blockers.length === 0) return null;
  return `Merge isn't offered here: ${blockers.join("; ")}.`.slice(0, 400);
}
